FROM rust:1.99-bookworm AS rust
FROM ubuntu:24.04 AS build
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates cmake file pkg-config libwebkit2gtk-4.1-dev \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libsecret-1-dev \
    nodejs npm && rm -rf /var/lib/apt/lists/*
RUN npm install --global @tauri-apps/cli@2.12.1
# GCC can fault in cc1 when compiling aws-lc-sys under x86 emulation.
RUN apt-get update && apt-get install -y --no-install-recommends clang && rm -rf /var/lib/apt/lists/*
ENV CC=clang CXX=clang++
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo/bin /usr/local/cargo/bin
WORKDIR /src
COPY src-tauri src-tauri
COPY ui ui
COPY docs/keyboard.md docs/
COPY LICENSE THIRD_PARTY_NOTICES.md WhatsNew.md ./
ARG VERSION
# The release's build number: What's New is compiled in with it (src-tauri/src/whats_new.rs).
ARG XC_BUILD
ARG MERGERIGHT_GITHUB_CLIENT_ID
ARG TARGETARCH
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=mergeright-target-${TARGETARCH},target=/src/src-tauri/target,sharing=locked \
    tauri build --bundles deb --config "{\"version\":\"$VERSION\"}" -- --locked && \
    arch=$(dpkg --print-architecture) && \
    pkg=src-tauri/target/release/bundle/deb/MergeRight_${VERSION}_${arch}.deb && \
    test "$(dpkg-deb -f "$pkg" Architecture)" = "$arch" && \
    test "$(dpkg-deb -f "$pkg" Version)" = "$VERSION" && \
    dpkg -i "$pkg" && test -x /usr/bin/mergeright && \
    mkdir /out && cp "$pkg" "/out/MergeRight-${VERSION}-ubuntu-$arch.deb"

FROM scratch
COPY --from=build /out/ /
