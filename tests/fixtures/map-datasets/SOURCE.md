# Corlecti Map's `map-datasets@1` conformance vectors

`v1/` is a verbatim copy of the vectors that Corlecti Map tests its data tables with. Never edit a file here: a red vector
is a defect to raise, not a file to change. The maintainer copies a new version from Map when the contract changes.

One named deviation: the map handle in `describe_dataset.by_handle.json` (`handle.map` and the `datasetId` of the request) and
in `create_dataset.handle_held.json` (`handle.map`) is `household` here, unlike in Map's copy. The
handle is an arbitrary word: no expected reply holds it. A new copy from Map needs the same change until Map has made it.

`biome.json` ignores this folder so that `biome check` never reformats a vector.
