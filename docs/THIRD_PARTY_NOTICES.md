# Third-party notices and preliminary license inventory

This is an inventory for project review, not a legal compatibility opinion. Verify notices and distribution terms before public release.

## Bundled runtime code

The prebuilt `index.html` embeds React 18.3.1 and ReactDOM 18.3.1. Their MIT license texts are provided as `vendor/react-LICENSE.txt` and `vendor/react-dom-LICENSE.txt`. The build downloads neither package at runtime. Rebuilding obtains package contents through npm and copies the upstream license files into `vendor/`.

## Locked npm packages

The checked-in `package-lock.json` records exact resolved versions. The direct and transitive package licenses reported by the package metadata used for this candidate are listed below.

| Package | Locked version | Reported license | Purpose |
| --- | ---: | --- | --- |
| React | 18.3.1 | MIT | UI runtime |
| ReactDOM | 18.3.1 | MIT | Browser DOM renderer |
| Scheduler | 0.23.2 | MIT | React runtime scheduling |
| TypeScript | 5.9.3 | Apache-2.0 | Build and type checking |
| @types/react | 18.3.27 | MIT | Type declarations |
| @types/react-dom | 18.3.7 | MIT | Type declarations |
| @types/prop-types | 15.7.15 | MIT | Type declarations |
| csstype | 3.2.4 | MIT | Type declarations |
| js-tokens | 4.0.0 | MIT | Transitive tooling dependency |
| loose-envify | 1.4.0 | MIT | Transitive tooling dependency |
| @playwright/test | 1.65.2 | Apache-2.0 | Browser testing |
| Playwright | 1.65.2 | Apache-2.0 | Browser testing |
| Playwright Core | 1.65.2 | Apache-2.0 | Browser testing |

Reconfirm this inventory against the final generated lockfile and upstream license files immediately before release. npm metadata may change when the dependency set changes.

## Other services and assets

The backend calls the DeepSeek API when a key is configured. Resource search accesses Bilibili and YouTube. These services have separate terms and may require independent authorization or configuration. No third-party image, font, or dataset files are included in this archive.
