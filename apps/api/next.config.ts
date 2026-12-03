import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  serverExternalPackages: ["@node-rs/argon2", "pg", "nodemailer"],
  partialPrefetching: true,
  /**
   * El `Cache-Control` de la API lo ponía el middleware, y el middleware ya no
   * existe: un servicio de Vercel no puede emitir middleware (la Edge
   * Function se rechaza en el deploy). La cabecera viaja ahora en la
   * configuración, que es donde puede vivir sin emitir una función extra.
   *
   * `private, no-store`: la respuesta de la API lleva datos del CRM y de la
   * sesión; ni un caché público ni uno privado la deben guardar.
   */
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default nextConfig;
