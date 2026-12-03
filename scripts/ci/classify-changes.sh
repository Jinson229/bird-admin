#!/usr/bin/env bash
set -euo pipefail

EVENT_NAME="${1:-pull_request}"

if [ "${EVENT_NAME}" != "pull_request" ]; then
  echo "run_backend=true"
  echo "run_frontend=true"
  echo "run_docker=true"
  exit 0
fi

run_backend=false
run_frontend=false
run_docker=false

while IFS= read -r file; do
  [ -z "${file}" ] && continue
  case "${file}" in
    openspec/*|.github/*|scripts/ci/*)
      run_backend=true
      run_frontend=true
      ;;
    backend/app/common/http/*|backend/app/common/exception/*|backend/app/common/validation/*|backend/app/common/auth/*|backend/app/common/database/BaseTable.php|backend/app/module/*/module.php|backend/app/module/*/permissions.php|backend/app/module/*/api/*|backend/app/module/*/controller/*|backend/app/module/*/routes.php|backend/config/route.php)
      run_backend=true
      run_frontend=true
      ;;
    frontend/src/common/http/*|frontend/src/common/types/*|frontend/src/common/auth/*|frontend/src/modules/index.ts|frontend/src/modules/*/index.ts)
      run_backend=true
      run_frontend=true
      ;;
    backend/Dockerfile|backend/docker-compose.yml|backend/composer.json|backend/composer.lock)
      run_backend=true
      run_docker=true
      ;;
    backend/*)
      run_backend=true
      ;;
    frontend/*)
      run_frontend=true
      ;;
  esac
done

echo "run_backend=${run_backend}"
echo "run_frontend=${run_frontend}"
echo "run_docker=${run_docker}"
