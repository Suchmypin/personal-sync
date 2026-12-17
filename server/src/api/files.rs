use std::path::PathBuf;

use axum::{
    Json,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use tokio::{fs, io::AsyncWriteExt};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use super::{ApiError, App, append_event, authenticate};

const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_STORAGE: i64 = 5_000_000_000;
// All writers take this lock before changing the set of stored attachments.
pub(crate) const STORAGE_LOCK: i64 = 0x4c53_4649_4c45_5300;
const INVALID_NAME: ApiError = ApiError(StatusCode::BAD_REQUEST, "invalid_file_name");
const TOO_LARGE: ApiError = ApiError(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large");
const CONFLICT: ApiError = ApiError(StatusCode::CONFLICT, "entry_conflict");

#[derive(FromRow, Serialize)]
pub(super) struct FileEntry {
    pub id: Uuid,
    pub source_device_id: Uuid,
    pub created_at: DateTime<Utc>,
    pub file_name: String,
    pub file_size: i64,
}

struct Temporary(PathBuf);

impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn storage_error(error: std::io::Error) -> ApiError {
    eprintln!("Ошибка файлового хранилища: {}", error.kind());
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "storage_error")
}

fn file_name(headers: &HeaderMap) -> Result<String, ApiError> {
    let encoded = headers
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 765)
        .ok_or(INVALID_NAME)?;
    let name = percent_decode_str(encoded)
        .decode_utf8()
        .map_err(|_| INVALID_NAME)?;
    if name.trim().is_empty()
        || name.len() > 255
        || name == "."
        || name == ".."
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(INVALID_NAME);
    }
    Ok(name.into_owned())
}

pub(super) async fn upload(
    State(app): State<App>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    body: Body,
) -> Result<impl IntoResponse, ApiError> {
    let device = authenticate(&app.db, &headers).await?;
    let name = file_name(&headers)?;
    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|size| size > MAX_FILE)
    {
        return Err(TOO_LARGE);
    }

    let temporary = Temporary(app.files_dir.join(format!(".{}.upload", Uuid::new_v4())));
    let mut file = fs::File::create_new(&temporary.0)
        .await
        .map_err(storage_error)?;
    let mut body = body.into_data_stream();
    let mut hash = Sha256::new();
    let mut size = 0u64;
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| ApiError(StatusCode::BAD_REQUEST, "incomplete_upload"))?;
        size += chunk.len() as u64;
        if size > MAX_FILE {
            return Err(TOO_LARGE);
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(storage_error)?;
    }
    file.sync_all().await.map_err(storage_error)?;
    drop(file);
    let size = size as i64;
    let hash = hash.finalize().to_vec();

    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(STORAGE_LOCK)
        .execute(&mut *tx)
        .await?;
    let inserted = sqlx::query_as::<_, FileEntry>(
        "INSERT INTO entries (id, source_device_id, kind, file_name, file_size, file_hash)
         VALUES ($1, $2, 'file', $3, $4, $5) ON CONFLICT (id) DO NOTHING
         RETURNING id, source_device_id, created_at, file_name, file_size",
    )
    .bind(id)
    .bind(device)
    .bind(&name)
    .bind(size)
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?;
    let (status, entry) = if let Some(entry) = inserted {
        let over_quota: bool = sqlx::query_scalar(
            "SELECT COALESCE(SUM(file_size), 0) > $1 FROM entries WHERE kind = 'file'",
        )
        .bind(MAX_STORAGE)
        .fetch_one(&mut *tx)
        .await?;
        if over_quota {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "storage_quota_exceeded",
            ));
        }
        fs::rename(&temporary.0, app.files_dir.join(id.to_string()))
            .await
            .map_err(storage_error)?;
        fs::File::open(&app.files_dir)
            .await
            .map_err(storage_error)?
            .sync_all()
            .await
            .map_err(storage_error)?;
        append_event(&mut tx, id).await?;
        (StatusCode::CREATED, entry)
    } else {
        let entry = sqlx::query_as::<_, FileEntry>(
            "SELECT id, source_device_id, created_at, file_name, file_size
             FROM entries WHERE id = $1 AND kind = 'file' AND source_device_id = $2
               AND file_name = $3 AND file_size = $4 AND file_hash = $5",
        )
        .bind(id)
        .bind(device)
        .bind(&name)
        .bind(size)
        .bind(&hash)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(CONFLICT)?;
        (StatusCode::OK, entry)
    };
    tx.commit().await?;
    if status == StatusCode::CREATED {
        let _ = app.changes.send(());
    }
    Ok((status, Json(entry)))
}

pub(super) async fn download(
    State(app): State<App>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    authenticate(&app.db, &headers).await?;
    let entry = sqlx::query_as::<_, FileEntry>(
        "SELECT id, source_device_id, created_at, file_name, file_size
         FROM entries WHERE id = $1 AND kind = 'file'",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?
    .ok_or(ApiError(StatusCode::NOT_FOUND, "file_not_found"))?;
    let file = fs::File::open(app.files_dir.join(id.to_string()))
        .await
        .map_err(storage_error)?;
    let disposition = format!(
        "attachment; filename*=UTF-8''{}",
        utf8_percent_encode(&entry.file_name, NON_ALPHANUMERIC)
    );
    let disposition = HeaderValue::from_str(&disposition)
        .map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "invalid_entry"))?;
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, entry.file_size)
        .header(header::CONTENT_DISPOSITION, disposition)
        .header("x-content-type-options", "nosniff")
        .body(Body::from_stream(ReaderStream::new(file)))
        .expect("static response headers"))
}
