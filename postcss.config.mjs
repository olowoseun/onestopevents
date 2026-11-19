// Tailwind v4. Only `src/app/(frontend)/styles.css` imports Tailwind, so Payload's /admin
// (a separate root layout) never receives its preflight or utilities.
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
}

export default config
