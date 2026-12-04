#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 1 || $1 != /* ]]; then
  echo "Usage: stop honey-web, then run $0 /absolute/path/to/backup-parent" >&2
  exit 2
fi

backup_parent=$1
data_dir=${HONEY_BACKUP_DATA_DIR:?Set HONEY_BACKUP_DATA_DIR}
compose_file=${HONEY_BACKUP_COMPOSE_FILE:?Set HONEY_BACKUP_COMPOSE_FILE}
compose_env=${HONEY_BACKUP_COMPOSE_ENV:?Set HONEY_BACKUP_COMPOSE_ENV}
project=${HONEY_COMPOSE_PROJECT:?Set HONEY_COMPOSE_PROJECT}

if [[ ! -d $backup_parent || ! -d $data_dir ]]; then
  echo 'Backup parent and data directory must both exist.' >&2
  exit 2
fi
if [[ $(realpath -- "$backup_parent")/ == "$(realpath -- "$data_dir")/"* ]]; then
  echo 'Use a backup parent outside the data directory.' >&2
  exit 2
fi

stage=$(mktemp -d -- "$backup_parent/.honey-incomplete.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
bundle="$backup_parent/honey-$(date -u +%Y%m%dT%H%M%SZ)-${stage##*.}"
tar -C "$data_dir" -czf "$stage/community.tar.gz" .
docker compose --project-name "$project" --env-file "$compose_env" -f "$compose_file" \
  exec -T postgres pg_dump -U graph-node -d graph-node --format=custom --no-owner > "$stage/subgraph.dump"
docker compose --project-name "$project" --env-file "$compose_env" -f "$compose_file" \
  exec -T postgres pg_restore --list < "$stage/subgraph.dump" > /dev/null
(cd "$stage" && sha256sum community.tar.gz subgraph.dump > SHA256SUMS)
mv -T -- "$stage" "$bundle"
printf '%s\n' "$bundle"
