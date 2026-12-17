use std::net::SocketAddr;

use anyhow::Result;
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{StatusCode, Uri, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use qrcode::{QrCode, render::svg};
use serde::Serialize;
use sqlx::PgPool;
use url::Url;

#[derive(Clone)]
struct Panel {
    db: PgPool,
    url: Url,
}

pub(crate) async fn serve(db: PgPool, listen: SocketAddr, url: Url) -> Result<()> {
    anyhow::ensure!(listen.ip().is_loopback(), "Панель должна слушать loopback");
    anyhow::ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.as_str().len() <= 512,
        "Для подключения требуется базовый HTTP(S)-адрес сервера"
    );
    let listener = tokio::net::TcpListener::bind(listen).await?;
    let port = listener.local_addr()?.port();
    let router = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../admin/index.html")) }),
        )
        .route(
            "/panel.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../admin/panel.js"),
                )
            }),
        )
        .route(
            "/panel.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../admin/panel.css"),
                )
            }),
        )
        .route("/codes", post(create_code))
        .layer(middleware::from_fn_with_state(port, local_request))
        .with_state(Panel { db, url });
    eprintln!("Панель Personal Sync: http://{}", listener.local_addr()?);
    axum::serve(listener, router).await?;
    Ok(())
}

async fn local_request(State(port): State<u16>, request: Request, next: Next) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    let authority = host.and_then(|value| value.parse::<axum::http::uri::Authority>().ok());
    let allowed = authority.as_ref().is_some_and(|authority| {
        matches!(authority.host(), "localhost" | "127.0.0.1" | "[::1]")
            && authority.port_u16().unwrap_or(80) == port
            && !authority.as_str().contains('@')
    });
    let mutation = request.method() == axum::http::Method::POST;
    let same_origin = !mutation
        || request
            .headers()
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<Uri>().ok())
            .is_some_and(|origin| {
                origin.scheme_str() == Some("http") && origin.authority() == authority.as_ref()
            });
    if !allowed || !same_origin {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static(
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    ));
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    response
}

#[derive(Serialize)]
struct Payload<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    url: &'a str,
    code: &'a str,
}

#[derive(Serialize)]
struct PairingCode {
    url: String,
    code: String,
    expires_at: DateTime<Utc>,
    qr: String,
}

async fn create_code(State(panel): State<Panel>) -> Result<Json<PairingCode>, StatusCode> {
    let (code, expires_at) = crate::issue_pairing(&panel.db)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let url = panel.url.as_str().trim_end_matches('/').to_owned();
    let payload = serde_json::to_vec(&Payload {
        kind: "personal-sync-pair",
        url: &url,
        code: &code,
    })
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let qr = QrCode::new(payload)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .render::<svg::Color>()
        .min_dimensions(300, 300)
        .build();
    let qr = format!("data:image/svg+xml;base64,{}", STANDARD.encode(qr));
    Ok(Json(PairingCode {
        url,
        code,
        expires_at,
        qr,
    }))
}
