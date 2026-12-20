#!/bin/sh
# Build the Winkit computer session images locally (VPS or dev machine)
# and tag them exactly as the daemon expects:
#   winkit/computer:latest   standard GUI desktop
#   winkit/computer:blender  + Blender (heavy slot)
# CI (.github/workflows/computer-image.yml) builds the same images and
# publishes ghcr.io/yaegerbomb42/winkit-computer:{latest,blender} on main;
# pulling + retagging those is equivalent — see docs/computer-deploy.md.
set -eu
cd "$(dirname "$0")"
VARIANT="${1:-all}"
case "$VARIANT" in
  standard|all)
    docker build --build-arg INSTALL_BLENDER=0 -t winkit/computer:latest .
    ;;
esac
case "$VARIANT" in
  blender|all)
    docker build --build-arg INSTALL_BLENDER=1 -t winkit/computer:blender .
    ;;
esac
case "$VARIANT" in
  standard|blender|all) ;;
  *) echo "usage: build.sh [standard|blender|all]" >&2; exit 2 ;;
esac
docker images winkit/computer
