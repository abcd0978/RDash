#!/bin/bash
# RDash .deb 빌드 — node 를 함께 넣어 /opt/rdash 에 설치되는 패키지를 만든다 (WSL·우분투에서 실행)
set -e
NODE_VERSION=v24.19.0
ARCH=amd64
NODE_ARCH=x64
REPO="$(cd "$(dirname "$0")" && pwd)"
VERSION="$(grep -m1 '"version"' "$REPO/package.json" | cut -d'"' -f4)"
WORK="$(mktemp -d)"
PKG="$WORK/pkg"
APP="$PKG/opt/rdash"
trap 'rm -rf "$WORK"' EXIT

curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-$NODE_ARCH.tar.xz" | tar -xJ -C "$WORK"
NODE_DIR="$WORK/node-$NODE_VERSION-linux-$NODE_ARCH"

mkdir -p "$APP/node/bin" "$PKG/usr/bin" "$PKG/usr/share/applications" "$PKG/DEBIAN"
cd "$REPO"
git ls-files -co --exclude-standard | grep -v -e '\.exe$' -e '\.cmd$' -e '\.cs$' -e '\.ico$' -e '^build-deb\.sh$' | while IFS= read -r f; do
  [ -f "$f" ] && install -D -m 644 "$f" "$APP/$f"
done
chmod 755 "$APP/rdash.sh" "$APP/run.sh" "$APP/index.js"
cd "$APP"
PATH="$NODE_DIR/bin:$PATH" RDASH_NO_AUTOAPT=1 npm ci --omit=dev --no-audit --no-fund
cp "$NODE_DIR/bin/node" "$APP/node/bin/node"
ln -s /opt/rdash/rdash.sh "$PKG/usr/bin/rdash"

cat > "$PKG/usr/share/applications/rdash.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=RDash
Comment=RDash — ROS 웹 대시보드
Exec=/opt/rdash/rdash.sh
Icon=/opt/rdash/rdash.png
Terminal=true
Categories=Development;
DESK

cat > "$PKG/DEBIAN/control" <<CTRL
Package: rdash
Version: $VERSION
Architecture: $ARCH
Maintainer: ALUX SW <noreply@localhost>
Depends: xdg-utils
Section: devel
Priority: optional
Installed-Size: $(du -sk "$PKG" | cut -f1)
Description: RDash — ROS 웹 대시보드
 서버를 띄우고 브라우저로 RDash 를 연다. node 포함.
CTRL

dpkg-deb --root-owner-group -Zxz --build "$PKG" "$REPO/rdash_${VERSION}_${ARCH}.deb"
