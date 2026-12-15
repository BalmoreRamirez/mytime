import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "MyTime | Agenda diaria",
    short_name: "MyTime",
    description: "Organiza tu día y avanza a tu ritmo.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#fffefa",
    theme_color: "#fffefa",
    icons: [
      { src: "/icons/mytime-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/mytime-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
