#!/usr/bin/env bash
set -euo pipefail

RES_CHANGES="${RES_CHANGES:-}"
RES_OPENSPEC="${RES_OPENSPEC:-}"
NEED_BACKEND="${NEED_BACKEND:-}"
RES_BACKEND="${RES_BACKEND:-}"
NEED_FRONTEND="${NEED_FRONTEND:-}"
RES_FRONTEND="${RES_FRONTEND:-}"
NEED_DOCKER="${NEED_DOCKER:-}"
RES_DOCKER="${RES_DOCKER:-}"

echo "changes:           ${RES_CHANGES}"
echo "openspec-validate: ${RES_OPENSPEC}"
echo "backend-gates:     need=${NEED_BACKEND} result=${RES_BACKEND}"
echo "frontend-gates:    need=${NEED_FRONTEND} result=${RES_FRONTEND}"
echo "backend-docker:    need=${NEED_DOCKER} result=${RES_DOCKER}"

if [ "${RES_CHANGES}" != "success" ]; then
  echo "Scope detection job (changes) must succeed."
  exit 1
fi

if [ "${RES_OPENSPEC}" != "success" ]; then
  echo "OpenSpec strict validation must succeed."
  exit 1
fi

check_conditional_job() {
  local name="$1"
  local needed="$2"
  local result="$3"

  if [ "${needed}" = "true" ]; then
    if [ "${result}" != "success" ]; then
      echo "Required job ${name} was scheduled (need=true) but ended with status: ${result}"
      exit 1
    fi
  elif [ "${needed}" = "false" ]; then
    if [ "${result}" != "skipped" ] && [ "${result}" != "success" ]; then
      echo "Unscheduled job ${name} ended with unexpected status: ${result}"
      exit 1
    fi
  else
    echo "Invalid schedule output for ${name}: need='${needed}'"
    exit 1
  fi
}

check_conditional_job "backend-gates" "${NEED_BACKEND}" "${RES_BACKEND}"
check_conditional_job "frontend-gates" "${NEED_FRONTEND}" "${RES_FRONTEND}"
check_conditional_job "backend-docker" "${NEED_DOCKER}" "${RES_DOCKER}"
