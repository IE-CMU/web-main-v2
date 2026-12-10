// @ts-check
import { defineConfig } from "astro/config";

import node from "@astrojs/node";

import vue from "@astrojs/vue";

import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  adapter: node({
    mode: "standalone",
  }),
  integrations: [vue()],
  vite: {
    plugins: [tailwindcss()],
  },
  i18n: {
    locales: ["th", "en"], // Make sure the order of locales is consistent with the order in localeList in src/utils/locale.ts.
    defaultLocale: "th", // Default locale is Thai.
    routing: { prefixDefaultLocale: false }, // Don't prefix default locale (th) in URL.
  },
});
