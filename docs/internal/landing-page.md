# Landing page and website

The public website lives in its own repository,
[payloadbay/website](https://github.com/payloadbay/website). It is not part of
the self-hosted application or its Docker images. Rework for the hosted alpha is
tracked in [#32](https://github.com/payloadbay/payloadbay/issues/32).

## Stack and delivery

- Next.js App Router, HeroUI v3 public components and Tabler icons, matching the
  product application.
- Pre-rendered and exported as static files, published through GitHub Pages.
- No application server, analytics, cookies, signup form or third-party font
  request. Alpha requests open the visitor's email client; nothing is sent
  automatically.
- `SITE_URL` controls the base path, canonical URL, social metadata, robots and
  sitemap. It must be consistent between build and checks.
- Moving to the project domain is a separate DNS and HTTPS handoff described in
  the website repository's `DOMAIN.md`. No DNS change is part of content work.

## Content rules

- Hosted alpha access is private and requested by email.
- Claims come from the implemented product, not plans. Do not advertise public
  sign-ups, prices, SLAs, exactly-once delivery or enterprise features.
- The event inspection data shown is an example, not live traffic.
- Brand assets are copied unchanged from the
  [brand repository](https://github.com/payloadbay/brand) at a pinned commit;
  see [brand usage](../brand-usage.md).
- Keep proprietary HeroUI Pro source out of the public repository.

## Checking changes

```sh
bun install --frozen-lockfile
bun run check
bun run build
```

Review complete interactions at 320px, 390px, tablet and desktop widths,
including sticky headers, wrapping, focus, keyboard dismissal and reduced motion.
