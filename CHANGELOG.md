# Changelog

## 1.1.0 (2027-01-01)

### Added

- Spools show their finish: translucent, silk, metal, marble, sparkle, wood, carbon fiber and glass fiber. Two black spools no longer look the same. Shared images show it too.
- Stats page: weight, length, materials, brands and colors, what is running out or forgotten, and a wheel of the whole collection. In the sidebar on a computer, at the top of Settings on a phone.
- QR labels: print one for a spool or for a whole selection, on a label printer or on A4 and US Letter sheets. Scanning it with a phone opens the spool, ready to log a print.
- NFC tags: write the same link to a blank sticker from Chrome on Android, then tap it instead of scanning.
- A scan or tap opens two panels, Log a print and Weigh. Each user picks in Settings which one comes first.
- Two-factor sign-in with any authenticator app, such as Authy. Each user chooses to turn it on, and gets recovery codes in case they lose their phone.
- Export and import in Settings: one file with your spools, racks and wishlist, plus the filaments an admin added or edited in the catalog. Importing can add to what you have or replace it.
- `GET /api/v1/export`, which also works with a read-only token, for automatic backups.

### Fixed

- On Safari and iPhone, cards could keep the wrong height after switching between list and grid.

### Updating

Pull the new image and restart.

Two-factor sign-in is only offered once `NEMATHEQUE_SECRET_KEY` is set. Generate one with `openssl rand -hex 32`, add it to `.env`, and pass it to the app in `docker-compose.yml` as the current file does.

## 1.0.0 (2026-12-30)

First release.
