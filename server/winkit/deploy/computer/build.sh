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
case "${1:-all}" in
  standard)
    docker build --build-arg SRC_TREE="${SRC_TREE:-dev}" --build-arg INSTALL_BLENDER=0 -t winkit/computer:latest .
    ;;
  blender)
    docker build --build-arg SRC_TREE="${SRC_TREE:-dev}" --build-arg INSTALL_BLENDER=1 -t winkit/computer:blender .
    ;;
  all)
    docker build --build-arg SRC_TREE="${SRC_TREE:-dev}" --build-arg INSTALL_BLENDER=0 -t winkit/computer:latest .
    docker build --build-arg SRC_TREE="${SRC_TREE:-dev}" --build-arg INSTALL_BLENDER=1 -t winkit/computer:blender .
    ;;
  *)
    echo "usage: build.sh [standard|blender|all]" >&2
    exit 2
    ;;
esac
docker images winkit/computer
