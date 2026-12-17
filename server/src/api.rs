mod files;
pub(crate) use files::STORAGE_LOCK;

use std::{
    convert::Infallible,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode, header},
    middleware,
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::{digest, secret};

const MAX_TEXT: usize = 256 * 1024;

#[derive(Clone)]
struct App {
    db: PgPool,
    files_dir: PathBuf,
    changes: broadcast::Sender<()>,
    pair_attempts: Arc<Mutex<(Instant, usize)>>,
}

pub(crate) fn router(db: PgPool, files_dir: PathBuf) -> Router {
    let (changes, _) = broadcast::channel(32);
    Router::new()
        .route(
            "/v1/pairing/claim",
            post(pair).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/v1/entries",
            post(create).layer(DefaultBodyLimit::max(7 * MAX_TEXT)),
        )
        .route("/v1/changes", get(changes_page))
        .route("/v1/events", get(events))
        .route("/v1/files/{id}", get(files::download).put(files::upload))
        .layer(middleware::map_response(|mut response: Response| async {
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("no-store"),
            );
            response
        }))
        .with_state(App {
            db,
            files_dir,
            changes,
            pair_attempts: Arc::new(Mutex::new((Instant::now(), 0))),
        })
}

#[derive(Serialize)]
struct ErrorBody {
    code: &'static str,
}

struct ApiError(StatusCode, &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (self.0, Json(ErrorBody { code: self.1 })).into_response();
        if self.0 == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, 60.into());
        }
        response
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(_: sqlx::Error) -> Self {
        eprintln!("Ошибка запроса PostgreSQL");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "database_error")
    }
}

fn json<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value).map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError(StatusCode::PAYLOAD_TOO_LARGE, "body_too_large")
        } else {
            ApiError(StatusCode::BAD_REQUEST, "invalid_body")
        }
    })
}

async fn authenticate(db: &PgPool, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let unauthorized = || ApiError(StatusCode::UNAUTHORIZED, "invalid_token");
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, token)| scheme.eq_ignore_ascii_case("bearer") && token.len() == 43)
        .map(|(_, token)| token)
        .ok_or_else(unauthorized)?;
    sqlx::query_scalar("SELECT id FROM devices WHERE token_hash = $1 AND revoked_at IS NULL")
        .bind(digest(token))
        .fetch_optional(db)
        .await?
        .ok_or_else(unauthorized)
}

#[derive(Deserialize)]
struct Claim {
    code: String,
    name: String,
    platform: String,
}

#[derive(Serialize)]
struct Credentials {
    device_id: Uuid,
    token: String,
}

async fn pair(
    State(app): State<App>,
    body: Result<Json<Claim>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let claim = json(body)?;
    let name = claim.name.trim();
    let code = claim.code.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || name.chars().any(char::is_control)
        || !matches!(claim.platform.as_str(), "android" | "ios" | "linux")
        || code.is_empty()
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_device"));
    }
    {
        let mut attempts = app.pair_attempts.lock().expect("pairing rate limiter");
        if attempts.0.elapsed() >= Duration::from_secs(60) {
            *attempts = (Instant::now(), 0);
        }
        if attempts.1 >= 30 {
            return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
        }
        attempts.1 += 1;
    }
    let mut tx = app.db.begin().await?;
    let result = sqlx::query(
        "UPDATE pairing_codes SET used_at = now()
         WHERE code_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()",
    )
    .bind(digest(code))
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError(StatusCode::FORBIDDEN, "invalid_pairing_code"));
    }
    let device_id = Uuid::new_v4();
    let token =
        secret(32).map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "token_error"))?;
    sqlx::query("INSERT INTO devices (id, name, platform, token_hash) VALUES ($1, $2, $3, $4)")
        .bind(device_id)
        .bind(name)
        .bind(claim.platform)
        .bind(digest(&token))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Credentials { device_id, token })))
}

#[derive(Deserialize)]
struct NewEntry {
    id: Uuid,
    kind: String,
    text: String,
}

#[derive(FromRow, Serialize)]
struct Entry {
    id: Uuid,
    source_device_id: Uuid,
    text: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct TextEntry {
    kind: &'static str,
    #[serde(flatten)]
    entry: Entry,
}

async fn append_event(tx: &mut Transaction<'_, Postgres>, id: Uuid) -> Result<(), sqlx::Error> {
    let cursor: i64 = sqlx::query_scalar(
        "UPDATE feed_state SET cursor = cursor + 1 WHERE singleton RETURNING cursor",
    )
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("INSERT INTO feed_events (cursor, entry_id) VALUES ($1, $2)")
        .bind(cursor)
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    body: Result<Json<NewEntry>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let device = authenticate(&app.db, &headers).await?;
    let new = json(body)?;
    if new.kind != "text" || new.text.is_empty() || new.text.contains('\0') {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_text"));
    }
    if new.text.len() > MAX_TEXT {
        return Err(ApiError(StatusCode::PAYLOAD_TOO_LARGE, "text_too_large"));
    }
    let mut tx = app.db.begin().await?;
    let entry = sqlx::query_as::<_, Entry>(
        "INSERT INTO entries (id, source_device_id, text) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING RETURNING id, source_device_id, text, created_at",
    )
    .bind(new.id)
    .bind(device)
    .bind(&new.text)
    .fetch_optional(&mut *tx)
    .await?;

    let (status, entry) = if let Some(entry) = entry {
        append_event(&mut tx, entry.id).await?;
        (StatusCode::CREATED, entry)
    } else {
        let entry: Entry = sqlx::query_as(
            "SELECT id, source_device_id, text, created_at FROM entries WHERE id = $1 AND kind = 'text'",
        )
        .bind(new.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError(StatusCode::CONFLICT, "entry_conflict"))?;
        if entry.source_device_id != device || entry.text != new.text {
            return Err(ApiError(StatusCode::CONFLICT, "entry_conflict"));
        }
        (StatusCode::OK, entry)
    };
    tx.commit().await?;
    if status == StatusCode::CREATED {
        let _ = app.changes.send(());
    }
    Ok((
        status,
        Json(TextEntry {
            kind: "text",
            entry,
        }),
    ))
}

#[derive(Deserialize)]
struct ChangesQuery {
    after: Option<String>,
    limit: Option<i64>,
    include_files: Option<bool>,
}

#[derive(FromRow)]
struct StoredEvent {
    cursor: i64,
    id: Uuid,
    source_device_id: Uuid,
    created_at: DateTime<Utc>,
    text: Option<String>,
    file_name: Option<String>,
    file_size: Option<i64>,
}

#[derive(Serialize)]
struct FeedEvent {
    cursor: String,
    #[serde(rename = "type")]
    event_type: &'static str,
    entry: FeedEntry,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum FeedEntry {
    Text(Entry),
    File(files::FileEntry),
}

impl StoredEvent {
    fn into_event(self) -> Result<FeedEvent, ApiError> {
        let Self {
            cursor,
            id,
            source_device_id,
            created_at,
            text,
            file_name,
            file_size,
        } = self;
        let entry = if let Some(text) = text {
            FeedEntry::Text(Entry {
                id,
                source_device_id,
                text,
                created_at,
            })
        } else {
            let (Some(file_name), Some(file_size)) = (file_name, file_size) else {
                return Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, "invalid_entry"));
            };
            FeedEntry::File(files::FileEntry {
                id,
                source_device_id,
                created_at,
                file_name,
                file_size,
            })
        };
        Ok(FeedEvent {
            cursor: cursor.to_string(),
            event_type: "entry.created",
            entry,
        })
    }
}
#[derive(Serialize)]
struct ChangesPage {
    events: Vec<FeedEvent>,
    next_cursor: String,
    history_revision: String,
    has_more: bool,
}

async fn changes_page(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<ChangesQuery>, QueryRejection>,
) -> Result<Json<ChangesPage>, ApiError> {
    authenticate(&app.db, &headers).await?;
    let Query(query) = query.map_err(|_| ApiError(StatusCode::BAD_REQUEST, "invalid_query"))?;
    let after = query.after.as_deref().unwrap_or("0");
    let limit = query.limit.unwrap_or(100);
    if !after.bytes().all(|byte| byte.is_ascii_digit())
        || (after.len() > 1 && after.starts_with('0'))
        || !(1..=100).contains(&limit)
    {
        return Err(ApiError(StatusCode::BAD_REQUEST, "invalid_query"));
    }
    let cursor = after
        .parse::<i64>()
        .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "invalid_cursor"))?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let revision: i64 =
        sqlx::query_scalar("SELECT history_revision FROM feed_state WHERE singleton")
            .fetch_one(&mut *tx)
            .await?;
    let recent: Vec<StoredEvent> = sqlx::query_as(
        "SELECT f.cursor, e.id, e.source_device_id, e.text, e.created_at, e.file_name, e.file_size
         FROM feed_events f JOIN entries e ON e.id = f.entry_id
         WHERE f.cursor > $1 AND ($3 OR e.kind = 'text') ORDER BY f.cursor LIMIT $2",
    )
    .bind(cursor)
    .bind(limit + 1)
    .bind(query.include_files.unwrap_or(false))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let has_more = recent.len() > limit as usize;
    let events: Vec<FeedEvent> = recent
        .into_iter()
        .take(limit as usize)
        .map(StoredEvent::into_event)
        .collect::<Result<_, _>>()?;
    let next_cursor = events
        .last()
        .map_or_else(|| cursor.to_string(), |event| event.cursor.clone());
    Ok(Json(ChangesPage {
        events,
        next_cursor,
        history_revision: revision.to_string(),
        has_more,
    }))
}

async fn events(State(app): State<App>, headers: HeaderMap) -> Result<impl IntoResponse, ApiError> {
    let device = authenticate(&app.db, &headers).await?;
    let mut receiver = app.changes.subscribe();
    let mut revision: i64 =
        sqlx::query_scalar("SELECT history_revision FROM feed_state WHERE singleton")
            .fetch_one(&app.db)
            .await?;
    let stream = async_stream::stream! {
        yield Ok::<_, Infallible>(Event::default().event("ready").data("{}"));
        loop {
            let changed = match tokio::time::timeout(Duration::from_secs(3), receiver.recv()).await {
                Ok(Ok(())) => true,
                Ok(Err(_)) => break,
                Err(_) => false,
            };
            let state = sqlx::query_as::<_, (bool, i64)>(
                "SELECT EXISTS(SELECT 1 FROM devices WHERE id = $1 AND revoked_at IS NULL),
                        history_revision FROM feed_state WHERE singleton",
            ).bind(device).fetch_one(&app.db).await;
            let Ok((true, current_revision)) = state else { break };
            if changed || revision != current_revision {
                revision = current_revision;
                yield Ok(Event::default().event("changed").data("{}"));
            }
        }
    };
    Ok((
        [(header::HeaderName::from_static("x-accel-buffering"), "no")],
        Sse::new(stream).keep_alive(KeepAlive::default()),
    ))
}
