# Runs tests/desktop-smoke.py against a MergeRight .deb under Xvfb. See "Desktop UI smoke tests" in docs/development.md.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
COPY dist/ubuntu-smoke/*.deb /tmp/mergeright.deb
RUN apt-get update && apt-get install -y --no-install-recommends \
    /tmp/mergeright.deb webkit2gtk-driver xvfb xauth python3 && rm -rf /var/lib/apt/lists/* /tmp/mergeright.deb
COPY tests/desktop-smoke.py /
# Run with `docker run --init`: xvfb-run as PID 1 never reaps Xvfb and hangs.
CMD ["xvfb-run", "-a", "-s", "-screen 0 1440x1000x24", "python3", "/desktop-smoke.py", "/usr/bin/mergeright"]
