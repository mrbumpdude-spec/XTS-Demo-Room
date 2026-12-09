# XTS Demo Room

TwinCAT solution for an eight-mover XTS demo with a PLC application and a TwinCAT HMI operator overview.

Open `Base Project.sln` in TwinCAT XAE 3.1.4026.28. Install the required Beckhoff XTS and motion components and restore the TwinCAT HMI NuGet packages from `TcHmiProject1/packages.config`. The target routes, hardware configuration, and runtime licenses must match the installation.

Use XAE Live View for workstation testing. When publishing the HMI to the same IPC as the PLC, select the `remote` server configuration. Confirm the published ADS profile points to the intended PLC on port 851. Create a publish profile and configure HMI Server users and certificates for the target installation. Start with read-only feedback checks before testing operator commands.

The repository includes the solution, PLC and hardware configuration, HMI source and mappings, and the mover-mapping export repair utility. Package caches, generated runtime files, local licenses, and private server data are excluded.

## When publishing drops mover data

If the panel shows 16 of 48 PLC values and the mover aliases report `SYMBOL_NOT_MAPPED`, check the symbol table in XAE's running engineering server before publishing. The engineering server is the source for the publish configuration, and it can still hold older mappings after changes are made to the project JSON files.

1. In XAE, open **TcHmiProject1 → Server → TcHmiSrv → Mapped Symbols**.
2. Verify that `XtsOverview.MoverTrackPosition8` maps to `PLC1::MoverData::Position[7]`. The HMI's eight mover rows use ADS array indices 0 through 7.
3. If the new aliases are missing, export **TcHmiSrv Config** from the engineering server. From the project folder, run `node merge-xts-hmi-mappings.js "<path-to-export>"`, then import the generated JSON back into that engineering server. Keep the original export as a backup.
4. Publish with the `remote` configuration and verify that the panel reports **PLC data live**. This mapping repair does not require a PLC download.

Treat full server exports and merged import files as local configuration because they may contain private server settings.

## IV Bag Demo

Classic Demo is the PLC startup mode. Select **IV Bag Demo** while the machine is Disabled or Stopped. Enable and Start still follow the existing machine state. The IV mode tracks the movers dispatched to stations 4, 3, and 2, then simulates docking for 500 ms, dispensing for 1,500 ms, and nozzle retraction for 500 ms. Clearing downstream busy releases a completed batch only while Running. The completed count increments on release and stays available across Stop and Disable for the current PLC session.

Stop, Disable, or a group fault cancels the active IV cycle. A fresh Start uses the normal return-to-queue sequence and collects a new batch. The downstream simulation setting is maintained independently of cycle progress. It can be cleared while stopped without releasing anything.

The overview expects **55 PLC values**. Before publishing, verify that XAE's active engineering-server map contains the six demo aliases (`DemoMode`, `DemoModeRequest`, `IVStep`, `IVBatchOccupied`, `IVDownstreamBusy`, and `IVCompletedBatches` under `XtsOverview`). Use the existing `remote` configuration. Mover 8 still reads ADS index 7 in all four mover families.

Run `node --test tests/iv-bag-demo.test.js` for the offline PLC scan simulation and HMI checks.

## Live Demo and XTS View

Live Demo uses Beckhoff's XTS View with the target's SystemView layout and native mover ID labels. The PLC batch panel remains beside it. Mover Diagnostics contains the eight mover rows and PLC symbol errors. Both views use the same 55 PLC values and command feedback.

The solution references `Beckhoff.TwinCAT.HMI.XTS.Controls` 4.4.5 and `Beckhoff.TwinCAT.HMI.XTS` 4.4.3. If restore does not find them, use **TcHmiProject1 → Manage NuGet Packages → Browse** and select **Beckhoff Offline Packages** (`C:\ProgramData\Beckhoff\NuGetPackages` on this engineering station), or **TwinCAT XTS Technology** on an installation that provides that source. Select the Controls version and review the companion server extension before accepting the changes. Reload the solution so the engineering server registers the package and extension. [Beckhoff installation instructions](https://infosys.beckhoff.com/content/1033/xts_software/10717648395.html)

The control's `TargetName` is `DemoRoomXts`. Check the same name under **TcXtsHmiServerExtension → TARGET_SYSTEMS**. The workstation profile uses AMS Net ID `169.254.28.94.1.1`, and the IPC-hosted `remote` profile uses the IPC's local XTS runtime at `127.0.0.1.1.1`. These are XTS View targets. The PLC ADS profiles are configured separately. When publishing with **XTS HMI Panel**, include **TcXtsHmiServerExtension**. [Beckhoff extension configuration](https://infosys.beckhoff.com/content/1033/xts_software/10732193291.html)

Confirm the track and eight mover IDs in Live View before publishing. The track's native station markers are disabled pending verification of the stations exposed by the running XTS model. The batch panel reads its staging positions and occupancy from the existing PLC interface.

## IV Line Simulation

Keep the internal `Reference/XTS_Flexible_IV_Bag_Filler-main` directory beside the `XTS Demo Room` solution directory. From the solution directory, run:

```powershell
node .\scripts\build-iv-line-simulation.cjs
```

The first build restores the dependencies pinned by the reference lockfile. Subsequent builds can use `--offline`. Build `TcHmiProject1` in XAE after generating the bundle so the project picks up `Imports/IVLineSimulation/index.html`. Use the existing XTS HMI Panel profile when publishing. The published page requires only the generated scene HTML. Keep the reference, build cache, and generated bundle private.

## IV Bag Production Demo

Select the mode while Disabled or Stopped. Enable and Start follow the normal machine controls. The sequence uses a 160 mm loading stop, a three-position queue at 280/400/520 mm, nitrogen at 650/770/890 mm, liquid at 1650/1770/1890 mm, discharge at 2010 mm, and return buffering at 2140/2260/2380 mm. Nitrogen and liquid maintain separate timed phases. Transfer reserves all three liquid positions and sends the downstream mover first. Downstream hold inhibits new discharge admissions. An already admitted mover can finish its simulated discharge. A fresh Start rebuilds the loading queue and clears interrupted virtual products. Counts are maintained for the PLC session.

The HMI uses a read-only `XtsOverview.ProdFeedback` mapping to `PLC1::MAIN::ProdFeedback` in both profiles. It carries nitrogen and liquid phases, their confirmed counts, completed batches and bags, and the eight mover product states in display order. Before publishing, confirm that the engineering server has this mapping and still reports all 55 expected values. PLC variables for the individual phases, product states, and timing presets are available to integrate with future recipes and visualization.

The live mover identification is AT9011-0070-0550. The saved XTS object still selects AT9011_0050 with AT9001_0550. Verify which configuration will be activated and inspect installed tooling and curve clearance before commissioning. The production route leaves the existing collision-avoidance configuration in place and uses the standard station moves. Build and run the offline checks with `node --test tests/*.test.*`.

## Live Production visualization

The Live Demo screen opens the live 3D view automatically when IV Bag Production Demo is selected. Classic and IV Bag Demo keep the native track view. Mover Diagnostics also hosts the native XTS View. IV Line Simulation remains the separate four-up concept.

From the XTS Demo Room directory, build the private live scene:

```powershell
node .\scripts\build-iv-line-simulation.cjs --live --offline
```

On a fresh workstation, omit `--offline` for the first dependency restore. Reopen the HMI project after generating the scene and build it before publishing. The generated `TcHmiProject1/Imports/IVLiveProduction/index.html` is a single local asset with the renderer and CAD embedded. Keep it private. Building without `--live` builds the separate concept scene.

The HMI still expects 55 PLC values. The existing read-only `ProdFeedback` symbol retains its first 14 fields and appends ten values: nitrogen elapsed/preset, liquid elapsed/preset, and the three assigned mover IDs for each station. Times are milliseconds. An older PLC can still report production status but needs the appended values to drive 3D animations. Keep the existing mappings and publish profile and deploy the PLC feedback update through your normal commissioning process.

Check the eight movers against the native XTS View, including the 3000-to-0 wrap. Verify all four camera presets, both three-up station animations, the downstream hold, and individual loading and discharge. Check that stale feedback stops the nozzle animations and freezes the displayed mover positions. Navigate between Live Production, Mover Diagnostics, and IV Line Simulation several times and confirm that the live scene resumes on fresh data.
