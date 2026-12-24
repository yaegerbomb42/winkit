import type { NextConfig } from "next";
import path from "node:path";

const isPages = process.env.NEXT_EXPORT_PAGES === "true";

const nextConfig: NextConfig = isPages
  ? {
      output: "export",
      basePath: process.env.NEXT_EXPORT_BASE_PATH ?? "/apps/winkit",
      images: { unoptimized: true },
      trailingSlash: true,
      outputFileTracingRoot: path.join(__dirname),
    }
  : {
      cacheComponents: true,
    };

export default nextConfig;
