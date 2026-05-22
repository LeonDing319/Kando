import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: {
    position: "top-left",
  },
  async redirects() {
    return [
      {
        source: "/archive",
        destination: "/themes",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
