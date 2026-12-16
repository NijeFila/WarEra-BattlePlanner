# Privacy policy

WarEra Battle Planner runs entirely in your browser. It has no server, no account system, no analytics and no
tracking.

## Data the extension stores

Your plans, the active plan and your panel preferences are saved with `chrome.storage.local` on your own
computer. They never leave your browser unless you share them yourself (a share code, an exported file or a
screenshot). Uninstalling the extension deletes this data.

## Network requests

The extension downloads WarEra's public map data (region shapes and names) from
`https://api2.warera.io` to `https://api5.warera.io`. The request is sent without cookies or credentials and
contains nothing about you or your plans. No other requests are made.

## Permissions

| Permission                                      | Why it is needed                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| `storage`                                       | Save your plans and preferences locally.                             |
| `activeTab`                                     | Capture the WarEra tab for briefing screenshots, after you allow it. |
| `https://app.warera.io/*`                       | Show the planner on the game page.                                   |
| `https://api2.warera.io/*` … `api5.warera.io/*` | Download the public map data.                                        |

Screenshots are created locally and saved straight to your downloads folder.

## Contact

Questions or concerns can be raised as an issue at
https://github.com/NijeFila/WarEra-BattlePlanner/issues.
