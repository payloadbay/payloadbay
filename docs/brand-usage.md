# Brand usage

The canonical brand reference is the
[Payload Bay Brand Guide](https://github.com/payloadbay/brand/blob/master/BRAND.md)
in the [brand repository](https://github.com/payloadbay/brand). This page
summarizes it for contributors; if they differ, the brand guide wins.

## Name and claims

- Write the product name as **Payload Bay**. Do not write "PayloadBay",
  "Payloadbay" or "PB" in public copy (identifiers excepted).
- Approved claims: "A safe landing place for every event.", "Receive instantly.
  Deliver reliably.", and "Reliable webhook delivery without coupling providers
  to your application."
- Do not claim exactly-once delivery, public sign-ups, prices or SLAs unless
  they exist.

## Logo and mark

| Need                         | Use                                                         |
| ---------------------------- | ----------------------------------------------------------- |
| First or prominent reference | Complete logo                                               |
| Narrow or square surface     | Mark                                                        |
| Light or unknown background  | Light panel or light rounded variant                        |
| Dark background              | Dark transparent padded, dark panel or dark rounded variant |

Use the generated files in the brand repository's `dist/` directory (`logo`,
`mark`, `icon`). Never edit generated files and never create a second editable
source; the only sources are the SVGs in `src/assets`.

Identity colors: navy `#09182B`, accent blue `#156FDE`, white `#FFFFFF`.
Interface tokens come from the brand repository's `DESIGN.md`. Typography is
Inter; the wordmark is vector artwork and must not be retyped.

## Do not

- Alter the logo or mark geometry, or add shadows, gradients or textures.
- Place navy artwork on dark backgrounds or white artwork on light ones.
- Combine the mark with a newly typed wordmark.
- Use nautical names (Dock, Ship, Harbor, Vessel, Captain, Cargo Route) as
  product resource names.

## Trademark note

The AGPL license covers the source code. It does not by itself grant rights to
use the name or logo to suggest endorsement. Whether to publish a trademark
policy is part of the [licensing decision](licensing-decision.md).
