mod admin;
mod api;

use std::{net::SocketAddr, path::PathBuf};

use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use clap::{Parser, Subcommand};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, postgres::PgPoolOptions};
use url::Url;
use uuid::Uuid;

#[derive(Parser)]
struct Args {
    #[arg(long, env = "PERSONAL_SYNC_DATABASE_URL", hide_env_values = true)]
    database_url: String,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Serve {
        #[arg(long, default_value = "127.0.0.1:8787")]
        listen: SocketAddr,
        #[arg(long)]
        unix_socket: Option<PathBuf>,
        #[arg(long, requires = "pairing_url")]
        admin_listen: Option<SocketAddr>,
        #[arg(long, requires = "admin_listen")]
        pairing_url: Option<Url>,
    },
    Pair,
    Devices,
    Revoke {
        id: Uuid,
    },
}

fn secret(bytes: usize) -> Result<String> {
    let mut random = vec![0; bytes];
    getrandom::fill(&mut random).map_err(|error| anyhow::anyhow!("{error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(random))
}

fn digest(secret: &str) -> Vec<u8> {
    Sha256::digest(secret.as_bytes()).to_vec()
}

async fn issue_pairing(db: &PgPool) -> Result<(String, DateTime<Utc>)> {
    let code = secret(18)?;
    let expires_at = sqlx::query_scalar(
        "INSERT INTO pairing_codes VALUES ($1, now() + interval '10 minutes', NULL)
         RETURNING expires_at",
    )
    .bind(digest(&code))
    .fetch_one(db)
    .await?;
    Ok((code, expires_at))
}

async fn serve_app(db: PgPool, listen: SocketAddr, unix_socket: Option<PathBuf>) -> Result<()> {
    if let Some(path) = unix_socket {
        let listener = tokio::net::UnixListener::bind(&path)?;
        eprintln!("Personal Sync: {}", path.display());
        axum::serve(listener, api::router(db)).await?;
    } else {
        let listener = tokio::net::TcpListener::bind(listen).await?;
        eprintln!("Personal Sync: {}", listener.local_addr()?);
        axum::serve(listener, api::router(db)).await?;
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    let db = PgPoolOptions::new()
        .max_connections(12)
        .connect(&args.database_url)
        .await
        .context("Не удалось подключиться к PostgreSQL")?;
    sqlx::migrate!().run(&db).await?;

    match args.command {
        Command::Serve {
            listen,
            unix_socket,
            admin_listen,
            pairing_url,
        } => {
            if let (Some(address), Some(url)) = (admin_listen, pairing_url) {
                let panel = admin::serve(db.clone(), address, url);
                tokio::try_join!(serve_app(db, listen, unix_socket), panel)?;
            } else {
                serve_app(db, listen, unix_socket).await?;
            }
        }
        Command::Pair => {
            let (code, _) = issue_pairing(&db).await?;
            println!("{code}");
        }
        Command::Devices => {
            let devices: Vec<(Uuid, String, String, bool)> = sqlx::query_as(
                "SELECT id, name, platform, revoked_at IS NOT NULL FROM devices ORDER BY created_at",
            )
            .fetch_all(&db)
            .await?;
            for (id, name, platform, revoked) in devices {
                let status = if revoked {
                    "отозвано"
                } else {
                    "активно"
                };
                println!("{id}\t{platform}\t{status}\t{name:?}");
            }
        }
        Command::Revoke { id } => {
            let result = sqlx::query(
                "UPDATE devices SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
            )
            .bind(id)
            .execute(&db)
            .await?;
            anyhow::ensure!(
                result.rows_affected() == 1,
                "Активное устройство не найдено"
            );
        }
    }
    Ok(())
}
