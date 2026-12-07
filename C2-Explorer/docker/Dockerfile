FROM osrf/ros:noetic-desktop-full

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    git \
    wget \
    ca-certificates \
    libglfw3-dev \
    libglew-dev \
    libdw-dev \
    && rm -rf /var/lib/apt/lists/*

# Build and install NLopt v2.7.1
RUN git clone --depth 1 -b v2.7.1 https://github.com/stevengj/nlopt.git /tmp/nlopt \
    && cd /tmp/nlopt \
    && mkdir build && cd build \
    && cmake .. \
    && make -j$(nproc) \
    && make install \
    && ldconfig \
    && rm -rf /tmp/nlopt

# Build and install LKH-3 from bundled lkh_mtsp_solver source
COPY src/swarm_exploration/utils/lkh_mtsp_solver /tmp/lkh_src
RUN cd /tmp/lkh_src \
    && gcc -O3 -Iinclude LKHmain.c src/*.c -lm -o /usr/local/bin/LKH \
    && rm -rf /tmp/lkh_src

WORKDIR /workspace
