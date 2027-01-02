package server

import "nematheque/internal/catalog"

// routes is the whole API. The OpenAPI document is generated from it.
func (s *Server) routes() []route {
	return []route{
		{"GET", "/instance", "Instance", "Server status", "", public, nil, nil, Instance{}, (*call).instance},
		{"POST", "/setup/check", "Instance", "Check the setup code", "Only on a new server.", public, nil, SetupCheck{}, nil, (*call).setupCheck},
		{"POST", "/setup", "Instance", "Create the admin account and settings", "Only on a new server.", public, nil, SetupInput{}, User{}, (*call).setup},

		{"POST", "/auth/login", "Account", "Sign in", "Sets a session cookie. With 2FA on, the first answer is an error with the reason two_factor_required: send the same request again with the code.", public, nil, LoginInput{}, User{}, (*call).login},
		{"POST", "/auth/register", "Account", "Create an account", "Only when registration is open.", public, nil, Credentials{}, User{}, (*call).register},
		{"POST", "/auth/logout", "Account", "Sign out", "", public, nil, nil, nil, (*call).logout},
		{"GET", "/me", "Account", "Current user", "", account, nil, nil, User{}, func(c *call) (any, error) { return c.user, nil }},
		{"PATCH", "/me", "Account", "Change your preferences", "", session, nil, MePatch{}, User{}, (*call).updateMe},
		{"POST", "/me/password", "Account", "Change the password", "Signs out every other session.", session, nil, PasswordChange{}, nil, (*call).changePassword},
		{"POST", "/me/logout-everywhere", "Account", "Sign out every other session", "", session, nil, nil, nil, (*call).logoutEverywhere},
		{"GET", "/me/2fa", "Account", "Two-factor status", "", session, nil, nil, TwoFactor{}, (*call).twoFactor},
		{"POST", "/me/2fa/setup", "Account", "Start the two-factor setup", "Returns the secret for an authenticator app. Nothing changes until a code is confirmed.", session, nil, PasswordInput{}, TwoFactorSetup{}, (*call).setupTwoFactor},
		{"POST", "/me/2fa/enable", "Account", "Turn two-factor on", "Needs a code from the app. Returns the recovery codes, only once, and signs out every other session.", session, nil, CodeInput{}, RecoveryCodes{}, (*call).enableTwoFactor},
		{"POST", "/me/2fa/disable", "Account", "Turn two-factor off", "", session, nil, SecondFactorInput{}, nil, (*call).disableTwoFactor},
		{"POST", "/me/2fa/recovery-codes", "Account", "Replace the recovery codes", "The old ones stop working.", session, nil, SecondFactorInput{}, RecoveryCodes{}, (*call).renewRecoveryCodes},
		{"GET", "/me/tokens", "Account", "List API tokens", "", session, nil, nil, []Token{}, (*call).listTokens},
		{"POST", "/me/tokens", "Account", "Create an API token", "The secret is only returned once.", session, nil, TokenInput{}, Token{}, (*call).createToken},
		{"DELETE", "/me/tokens/{id}", "Account", "Revoke an API token", "", session, nil, nil, nil, (*call).deleteToken},

		{"GET", "/spools", "Inventory", "List spools", "", account, nil, nil, []Spool{}, (*call).listSpools},
		{"POST", "/spools", "Inventory", "Add spools", "", account, nil, SpoolInput{}, []Spool{}, (*call).createSpools},
		{"GET", "/spools/{id}", "Inventory", "Get a spool", "", account, nil, nil, Spool{}, (*call).getSpool},
		{"PATCH", "/spools/{id}", "Inventory", "Edit a spool", "Only the fields you send change.", account, nil, SpoolPatch{}, Spool{}, (*call).updateSpool},
		{"DELETE", "/spools/{id}", "Inventory", "Delete a spool", "", account, nil, nil, nil, (*call).deleteSpool},
		{"POST", "/spools/{id}/weigh", "Inventory", "Set the remaining weight from a scale", "Send the reading with the spool on the scale; the empty spool weight is subtracted.", account, nil, Weighing{}, Spool{}, (*call).weighSpool},
		{"PUT", "/spools/{id}/slot", "Inventory", "Place a spool in a rack", "If the slot is taken the two spools trade places. Returns every spool that moved.", account, nil, SlotInput{}, []Spool{}, (*call).placeSpool},
		{"POST", "/spools/bulk", "Inventory", "Change several spools at once", "", account, nil, BulkInput{}, nil, (*call).bulkSpools},
		{"POST", "/spools/labels", "Inventory", "Get the QR codes for labels", "Each code holds a link that opens the spool, for its owner only. It stays the same for the life of the spool.", account, nil, LabelInput{}, []Label{}, (*call).spoolLabels},
		{"POST", "/prints", "Inventory", "Log a print", "Takes the weight from each spool and returns them. With the print history on, the print is also kept: the Location header gives its address, and everything but the weight can be filled in later. With it off, the other fields are ignored.", account, nil, PrintInput{}, []Spool{}, (*call).logPrint},

		{"GET", "/prints", "Print history", "List prints", "Newest first. Nothing is added while the print history is off, see PATCH /me.", account, nil, nil, []Print{}, (*call).listPrints},
		{"GET", "/prints/{id}", "Print history", "Get a print", "", account, nil, nil, Print{}, (*call).getPrint},
		{"PATCH", "/prints/{id}", "Print history", "Edit a print", "Only the fields you send change. Correcting a weight can correct the spool by the same difference.", account, nil, PrintPatch{}, PrintChange{}, (*call).updatePrint},
		{"DELETE", "/prints/{id}", "Print history", "Delete a print", "Returns the spools that got their filament back.", account, []param{
			{"give_back", "string", "Put the filament back on its spools: all, or the ids of entries in spools, separated by commas. Default: none"},
		}, nil, []Spool{}, (*call).deletePrint},

		{"GET", "/racks", "Racks", "List racks", "", account, nil, nil, []Rack{}, (*call).listRacks},
		{"POST", "/racks", "Racks", "Add a rack", "", account, nil, RackInput{}, Rack{}, (*call).createRack},
		{"PUT", "/racks/{id}", "Racks", "Rename, resize or reshape a rack", "`hidden` lists the slots to leave out. Spools that no longer fit move to the first free slots.", account, nil, RackInput{}, Rack{}, (*call).updateRack},
		{"DELETE", "/racks/{id}", "Racks", "Delete a rack", "Its spools stay in the inventory.", account, nil, nil, nil, (*call).deleteRack},

		{"GET", "/wishlist", "Wishlist", "List wishes", "", account, nil, nil, []Wish{}, (*call).listWishes},
		{"POST", "/wishlist", "Wishlist", "Add a wish", "Adding the same filament again raises its quantity.", account, nil, WishInput{}, Wish{}, (*call).createWish},
		{"PATCH", "/wishlist/{id}", "Wishlist", "Edit a wish", "", account, nil, WishPatch{}, Wish{}, (*call).updateWish},
		{"DELETE", "/wishlist/{id}", "Wishlist", "Delete a wish", "", account, nil, nil, nil, (*call).deleteWish},
		{"POST", "/wishlist/{id}/receive", "Wishlist", "Move a bought wish to the inventory", "", account, nil, ReceiveInput{}, []Spool{}, (*call).receiveWish},

		{"GET", "/catalog", "Catalog", "Search the catalog", "", account, []param{
			{"q", "string", "Words to match in the brand, type, color and finish"},
			{"material", "string", "Comma separated, for example PLA,PETG"},
			{"brand", "string", "Comma separated"},
			{"finish", "string", "Comma separated, for example silk,matte"},
			{"family", "string", "Comma separated color families, for example red,blue"},
			{"near", "string", "Hex color without #. Sorts by closest color"},
			{"sort", "string", "brand (default) or color"},
			{"discontinued", "boolean", "Include discontinued filaments"},
			{"limit", "integer", "1 to 200, default 60"},
			{"offset", "integer", "Default 0"},
		}, nil, CatalogPage{}, (*call).searchCatalog},
		{"GET", "/catalog/facets", "Catalog", "Values to filter the catalog by", "", account, nil, nil, Facets{}, (*call).facets},
		{"GET", "/catalog/{id}", "Catalog", "Get a filament", "", account, nil, nil, Filament{}, (*call).getCatalogFilament},
		{"POST", "/catalog", "Catalog", "Add a filament", "Admin only.", admin, nil, catalog.Filament{}, Filament{}, (*call).createFilament},
		{"PUT", "/catalog/{id}", "Catalog", "Edit a filament", "Admin only. Catalog updates never overwrite an edited filament.", admin, nil, catalog.Filament{}, Filament{}, (*call).updateFilament},
		{"DELETE", "/catalog/{id}", "Catalog", "Remove a filament", "Admin only. Spools that use it are kept.", admin, nil, nil, nil, (*call).deleteFilament},
		{"POST", "/catalog/sync", "Catalog", "Download the latest catalog", "Admin only.", admin, nil, nil, SyncResult{}, (*call).syncCatalog},

		{"GET", "/export", "Backup", "Export everything you own", "Spools, racks, wishlist and print history, with the catalog entries they use. For an admin, also every entry added or edited by hand.", account, nil, nil, Export{}, (*call).exportData},
		{"POST", "/import", "Backup", "Import an export", "Send the exported file as it is. Nothing changes if any part of it is refused. Only an admin adds entries to the catalog: for anyone else, a filament that is missing here becomes a generic one with the same name and color.", session, []param{
			{"mode", "string", "add (default), or replace to delete your spools, racks, wishlist and print history first"},
		}, Export{}, ImportResult{}, (*call).importData},

		{"GET", "/shares", "Sharing", "List share links", "", account, nil, nil, []Share{}, (*call).listShares},
		{"POST", "/shares", "Sharing", "Share a selection of spools", "", account, nil, ShareInput{}, Share{}, (*call).createShare},
		{"DELETE", "/shares/{id}", "Sharing", "Delete a share link", "", account, nil, nil, nil, (*call).deleteShare},
		{"GET", "/public/shares/{token}", "Sharing", "Read a shared selection", "No account needed.", public, nil, nil, PublicShare{}, (*call).viewShare},

		{"GET", "/admin/settings", "Administration", "Read server settings", "", admin, nil, nil, Settings{}, (*call).getSettings},
		{"PATCH", "/admin/settings", "Administration", "Change server settings", "", admin, nil, SettingsInput{}, Settings{}, (*call).updateSettings},
		{"GET", "/admin/users", "Administration", "List users", "", admin, nil, nil, []User{}, (*call).listUsers},
		{"POST", "/admin/users", "Administration", "Add a user", "", admin, nil, Credentials{}, User{}, (*call).adminCreateUser},
		{"PATCH", "/admin/users/{id}", "Administration", "Change a user's role, access or password", "two_factor: false turns 2FA off for someone who lost their phone.", admin, nil, UserPatch{}, User{}, (*call).updateUser},
		{"DELETE", "/admin/users/{id}", "Administration", "Delete a user and all their data", "", admin, nil, nil, nil, (*call).deleteUser},
	}
}
