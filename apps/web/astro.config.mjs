// @ts-check

import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import vercel from "@astrojs/vercel";
import tailwind from "@tailwindcss/vite";
import { defineConfig, fontProviders, svgoOptimizer } from "astro/config";
import { addLastmod } from "./src/lib/sitemap";

// https://astro.build/config
export default defineConfig({
  integrations: [mdx(), sitemap({ serialize: addLastmod })],
  vite: {
    plugins: [tailwind()],
  },
  site: "https://marblecms.com",
  trailingSlash: "never",
  image: {
    domains: [
      "images.marblecms.com",
      "media.marblecms.com",
      "cdn.marblecms.com",
    ],
  },
  adapter: vercel({
    webAnalytics: {
      enabled: true,
    },
    isr: {
      expiration: 3600,
      exclude: [/^\/(?!contributors\/?$).*/],
    },
  }),
  fonts: [
    {
      name: "Literata",
      cssVariable: "--font-literata",
      provider: fontProviders.fontsource(),
      weights: [400, 500, 600, 700],
      styles: ["normal"],
      subsets: ["latin"],
    },
    {
      name: "Geist",
      cssVariable: "--font-geist",
      provider: fontProviders.google(),
      weights: [400, 500, 600, 700],
      styles: ["normal"],
      subsets: ["latin"],
    },
  ],
  experimental: {
    svgOptimizer: svgoOptimizer(),
  },
});
