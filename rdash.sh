#!/bin/bash
# RDash 런처 — 서버를 띄우고, 서버가 찍는 로컬 주소를 브라우저로 연다
cd "$(dirname "$(readlink -f "$0")")"
PATH="$PWD/node/bin:$PATH"
URL_MARK='http://localhost:'
is_opened=0
node backend/server.js | while IFS= read -r line; do
  echo "$line"
  if [ "$is_opened" -eq 0 ] && [[ "$line" == *"$URL_MARK"* ]]; then
    xdg-open "${URL_MARK}${line#*"$URL_MARK"}" >/dev/null 2>&1 &
    is_opened=1
  fi
done
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  read -rp "서버가 종료되었습니다. 엔터를 누르면 닫힙니다."
fi
exit "$status"
