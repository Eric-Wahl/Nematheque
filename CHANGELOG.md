# Changelog

## 1.1.0 (2027-01-01)

### Added

- Spools show their finish: translucent, silk, metal, marble, sparkle, wood, carbon fiber and glass fiber. Two black spools no longer look the same. Shared images show it too.
- Stats page: weight, length, materials, brands and colors, what is running out or forgotten, and a wheel of the whole collection. In the sidebar on a computer, at the top of Settings on a phone.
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
