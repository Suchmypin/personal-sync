mod admin;
mod api;

use std::{net::SocketAddr, os::unix::fs::PermissionsExt, path::PathBuf};

use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use clap::{Parser, Subcommand};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgPool, postgres::PgPoolOptions};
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
        #[arg(long, default_value = "data/files")]
        files_dir: PathBuf,
    },
    Pair,
    ClearHistory {
        #[arg(long, default_value = "data/files")]
        files_dir: PathBuf,
    },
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

async fn serve_app(
    db: PgPool,
    listen: SocketAddr,
    unix_socket: Option<PathBuf>,
    files_dir: PathBuf,
) -> Result<()> {
    tokio::fs::create_dir_all(&files_dir).await?;
    tokio::fs::set_permissions(&files_dir, std::fs::Permissions::from_mode(0o700)).await?;
    let app = api::router(db, files_dir);
    if let Some(path) = unix_socket {
        let listener = tokio::net::UnixListener::bind(&path)?;
        eprintln!("Personal Sync: {}", path.display());
        axum::serve(listener, app).await?;
    } else {
        let listener = tokio::net::TcpListener::bind(listen).await?;
        eprintln!("Personal Sync: {}", listener.local_addr()?);
        axum::serve(listener, app).await?;
    }
    Ok(())
}

async fn clear_history(db: &PgPool, files_dir: PathBuf) -> Result<()> {
    let mut files = tokio::fs::read_dir(&files_dir)
        .await
        .context("Не удалось открыть хранилище вложений")?;
    // A dedicated connection holds the lock until both database and disk cleanup finish.
    let mut connection = db.acquire().await?.detach();
    sqlx::query("SELECT pg_advisory_lock($1)")
        .bind(api::STORAGE_LOCK)
        .execute(&mut connection)
        .await?;
    let mut tx = connection.begin().await?;
    sqlx::query("LOCK TABLE entries IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM feed_events")
        .execute(&mut *tx)
        .await?;
    let removed = sqlx::query("DELETE FROM entries")
        .execute(&mut *tx)
        .await?
        .rows_affected();
    sqlx::query("UPDATE feed_state SET history_revision = history_revision + 1 WHERE singleton")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let mut removed_files = 0;
    while let Some(file) = files.next_entry().await? {
        let name = file.file_name();
        if name
            .to_str()
            .and_then(|value| Uuid::parse_str(value).ok())
            .is_some()
            && file.file_type().await?.is_file()
        {
            tokio::fs::remove_file(file.path()).await?;
            removed_files += 1;
        }
    }
    println!("Удалено записей: {removed}. Удалено файлов: {removed_files}.");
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
            files_dir,
        } => {
            if let (Some(address), Some(url)) = (admin_listen, pairing_url) {
                let panel = admin::serve(db.clone(), address, url);
                tokio::try_join!(serve_app(db, listen, unix_socket, files_dir), panel)?;
            } else {
                serve_app(db, listen, unix_socket, files_dir).await?;
            }
        }
        Command::Pair => {
            let (code, _) = issue_pairing(&db).await?;
            println!("{code}");
        }
        Command::ClearHistory { files_dir } => clear_history(&db, files_dir).await?,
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
