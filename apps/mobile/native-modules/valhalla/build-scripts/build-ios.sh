#!/usr/bin/env bash
set -euo pipefail

# Build Valhalla as a static xcframework for iOS: an arm64 device (iphoneos)
# slice and an arm64 Simulator slice.
#
# The Simulator slice is the build that produced the working in-process engine
# (#145, #385). It is reconstructed from that build's own CMake caches, not
# from intent: every flag below is one the working build was configured with,
# and the archive list matches the shipped libvalhalla.a member for member. The
# device slice is the same build against the iphoneos SDK.
#
# Produces:
#   ../bin/ios/valhalla.xcframework   per slice, one static archive holding
#                                     Valhalla, protobuf, abseil, utf8_range
#                                     and LZ4
#   ../bin/ios/include                the headers the module compiles against
#                                     (Valhalla, its generated *.pb.h, protobuf)
#
# An Intel (x86_64) Simulator slice is NOT built. It has not been attempted, so
# this script does not pretend to.
#
# Prerequisites: Xcode with the iOS and iOS Simulator SDKs, CMake 3.20+
# (tested 4.4), Ninja, pkg-config. Run fetch-deps.sh first.
#
# Usage: ./build-ios.sh
# BUILD_ROOT and OUTPUT_DIR may be overridden, e.g. to rebuild into a scratch
# directory and compare against an existing build.
#
# Slice build trees live under ${BUILD_ROOT}/ios/<slice>/. The trees of the
# older single-slice layout (ios/sim as a Valhalla CMake tree, ios/stage,
# protobuf/ios-sim*, lz4-ios) are neither reused nor removed; delete them by
# hand. protobuf/host and protobuf/host-install are still used.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODULE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
DEPS_DIR="${MODULE_DIR}/deps"
BUILD_ROOT="${BUILD_ROOT:-${MODULE_DIR}/build}"
OUTPUT_DIR="${OUTPUT_DIR:-${MODULE_DIR}/bin/ios}"
PATCH_DIR="${SCRIPT_DIR}/patches"

IOS_MIN_VERSION="15.0"
JOBS="$(sysctl -n hw.ncpu)"

for dep in valhalla protobuf lz4 boost; do
  if [[ ! -d "${DEPS_DIR}/${dep}" ]]; then
    echo "Error: ${DEPS_DIR}/${dep} not found. Run fetch-deps.sh first." >&2
    exit 1
  fi
done

# --- 1. Patch abseil (vendored by protobuf) for Xcode 26 ---------------------
# Abseil's Randen copts loop probes x86_64 AES/SSE flags even when building for
# arm64, and Xcode 26's clang rejects them. Applied idempotently: a patch that
# reverses cleanly is already in.
ABSEIL_DIR="${DEPS_DIR}/protobuf/third_party/abseil-cpp"
ABSEIL_PATCH="${PATCH_DIR}/abseil-randen-arm64-only.patch"
if git -C "$ABSEIL_DIR" apply --reverse --check "$ABSEIL_PATCH" 2>/dev/null; then
  echo "abseil patch already applied."
else
  git -C "$ABSEIL_DIR" apply "$ABSEIL_PATCH"
  echo "Applied abseil patch."
fi

# --- 2. protoc for the host --------------------------------------------------
# Valhalla generates *.pb.h at build time, so it needs a protoc that runs on
# this Mac, of the same protobuf version as the library it links.
echo ""
echo "=== protobuf (host protoc) ==="
cmake -S "${DEPS_DIR}/protobuf" -B "${BUILD_ROOT}/protobuf/host" \
  -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DCMAKE_INSTALL_PREFIX="${BUILD_ROOT}/protobuf/host-install" \
  -Dprotobuf_BUILD_TESTS=OFF \
  -Dprotobuf_BUILD_CONFORMANCE=OFF \
  -Dprotobuf_BUILD_EXAMPLES=OFF \
  -Dprotobuf_ABSL_PROVIDER=module \
  -DABSL_BUILD_TESTING=OFF
cmake --build "${BUILD_ROOT}/protobuf/host" --parallel "$JOBS"
cmake --install "${BUILD_ROOT}/protobuf/host"

# --- 3-6. One slice: protobuf + abseil, LZ4, Valhalla, merged archive -------
# Called once per slice: "sim" (iphonesimulator) and "device" (iphoneos). Both
# are arm64 and use the same flags; only the SDK differs. Each slice gets its
# own build tree under ${BUILD_ROOT}/ios/<slice>, so the two never share an
# object file or a CMake cache.
build_slice() {
  local slice="$1" sysroot="$2" label="$3"
  local root="${BUILD_ROOT}/ios/${slice}"
  local flags=(
    -G Ninja
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_SYSTEM_NAME=iOS
    -DCMAKE_OSX_SYSROOT="$sysroot"
    -DCMAKE_OSX_ARCHITECTURES=arm64
    -DCMAKE_OSX_DEPLOYMENT_TARGET="${IOS_MIN_VERSION}"
  )

  echo ""
  echo "=== protobuf (${label}) ==="
  cmake -S "${DEPS_DIR}/protobuf" -B "${root}/protobuf" \
    "${flags[@]}" \
    -DCMAKE_INSTALL_PREFIX="${root}/protobuf-install" \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -Dprotobuf_BUILD_TESTS=OFF \
    -Dprotobuf_BUILD_CONFORMANCE=OFF \
    -Dprotobuf_BUILD_EXAMPLES=OFF \
    -Dprotobuf_BUILD_PROTOC_BINARIES=OFF \
    -Dprotobuf_ABSL_PROVIDER=module \
    -DABSL_BUILD_TESTING=OFF
  cmake --build "${root}/protobuf" --parallel "$JOBS"
  cmake --install "${root}/protobuf"

  # lz4 1.9.4's CMakeLists predates CMake 3.5, which CMake 4 refuses without
  # CMAKE_POLICY_VERSION_MINIMUM.
  echo ""
  echo "=== LZ4 (${label}) ==="
  cmake -S "${DEPS_DIR}/lz4/build/cmake" -B "${root}/lz4" \
    "${flags[@]}" \
    -DCMAKE_INSTALL_PREFIX="${root}/lz4-install" \
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
    -DBUILD_SHARED_LIBS=OFF \
    -DLZ4_BUILD_CLI=OFF \
    -DLZ4_POSITION_INDEPENDENT_LIB=ON
  cmake --build "${root}/lz4" --parallel "$JOBS"
  cmake --install "${root}/lz4"

  # Approach A needs no HTTP server: SERVICES/HTTP OFF drops prime_server, ZMQ
  # and libcurl (SPIKE.md §5). Valhalla finds LZ4 and zlib through pkg-config;
  # PKG_CONFIG_PATH puts this slice's LZ4 first, so its headers match the
  # library merged in below. zlib's headers come from the SDK and the library
  # ships with iOS.
  #
  # ENABLE_SINGLE_FILES_WERROR=OFF: Valhalla compiles some files with -Werror,
  # and Xcode 26's clang flags the bundled date library's ios.mm
  # (variable-length arrays, a sign comparison) and an unused variable in
  # tz_alt.cpp. Warnings in third-party code we do not patch; the working build
  # turned this off too.
  echo ""
  echo "=== Valhalla (${label}) ==="
  PKG_CONFIG_PATH="${root}/lz4-install/lib/pkgconfig${PKG_CONFIG_PATH:+:${PKG_CONFIG_PATH}}" \
  cmake -S "${DEPS_DIR}/valhalla" -B "${root}/valhalla" \
    "${flags[@]}" \
    -DCMAKE_CXX_STANDARD=17 \
    -DCMAKE_CXX_FLAGS=-Wno-deprecated-builtins \
    -DENABLE_TOOLS=OFF \
    -DENABLE_DATA_TOOLS=OFF \
    -DENABLE_SERVICES=OFF \
    -DENABLE_HTTP=OFF \
    -DENABLE_PYTHON_BINDINGS=OFF \
    -DENABLE_TESTS=OFF \
    -DENABLE_BENCHMARKS=OFF \
    -DENABLE_SINGLE_FILES_WERROR=OFF \
    -DENABLE_GDAL=OFF \
    -DENABLE_CCACHE=OFF \
    -DBoost_NO_BOOST_CMAKE=ON \
    -DBoost_INCLUDE_DIR="${DEPS_DIR}/boost" \
    -DProtobuf_INCLUDE_DIR="${root}/protobuf-install/include" \
    -DProtobuf_LIBRARY="${root}/protobuf-install/lib/libprotobuf.a" \
    -DProtobuf_PROTOC_EXECUTABLE="${BUILD_ROOT}/protobuf/host-install/bin/protoc"
  cmake --build "${root}/valhalla" --target valhalla --parallel "$JOBS"

  # The pod links a single static library, so everything Valhalla needs goes
  # in: libvalhalla, LZ4, and every protobuf/abseil/utf8_range archive except
  # libprotobuf-lite, whose objects duplicate libprotobuf's. 90 archives.
  echo ""
  echo "=== Merging archives (${label}) ==="
  local stage="${root}/stage"
  rm -rf "$stage"
  mkdir -p "$stage"
  local archives=("${root}/valhalla/src/libvalhalla.a" "${root}/lz4-install/lib/liblz4.a")
  local a
  for a in "${root}"/protobuf-install/lib/*.a; do
    [[ "$(basename "$a")" == "libprotobuf-lite.a" ]] && continue
    archives+=("$a")
  done
  echo "${#archives[@]} archives"
  # libtool warns for every object with no symbols (platform-specific sources
  # compiled empty for this target). Those are expected; keep them out of the
  # log.
  libtool -static -o "${stage}/libvalhalla.a" "${archives[@]}" 2> "${stage}/libtool.err"
}

build_slice sim iphonesimulator "iOS Simulator"
build_slice device iphoneos "iOS device"

# --- 7. Headers --------------------------------------------------------------
# What the module compiles against, gathered in one place so the podspec never
# reads a build tree: Valhalla's public headers (with the config.h its
# configure step writes), the *.pb.h it generated, and protobuf's headers.
# Taken from the simulator slice. The device slice's are the same files: one
# host protoc generates both sets of *.pb.h, from the same sources.
echo ""
echo "=== Staging headers ==="
INCLUDE_OUT="${OUTPUT_DIR}/include"
rm -rf "$INCLUDE_OUT"
mkdir -p "${INCLUDE_OUT}/valhalla/proto"
rsync -a --include='*/' --include='*.h' --exclude='*' \
  "${DEPS_DIR}/valhalla/valhalla/" "${INCLUDE_OUT}/valhalla/"
cp "${BUILD_ROOT}"/ios/sim/valhalla/src/valhalla/proto/*.pb.h "${INCLUDE_OUT}/valhalla/proto/"
rsync -a "${BUILD_ROOT}/ios/sim/protobuf-install/include/" "${INCLUDE_OUT}/"

# --- 8. xcframework ----------------------------------------------------------
echo ""
echo "=== Creating xcframework ==="
rm -rf "${OUTPUT_DIR}/valhalla.xcframework"
xcodebuild -create-xcframework \
  -library "${BUILD_ROOT}/ios/sim/stage/libvalhalla.a" \
  -library "${BUILD_ROOT}/ios/device/stage/libvalhalla.a" \
  -output "${OUTPUT_DIR}/valhalla.xcframework"

echo ""
echo "=== iOS build complete ==="
echo "Library: ${OUTPUT_DIR}/valhalla.xcframework (iOS device and Simulator, arm64)"
echo "Headers: ${INCLUDE_OUT}"
