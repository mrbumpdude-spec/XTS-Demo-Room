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

The overview expects **54 PLC values**. Before publishing, verify that XAE's active engineering-server map contains the six demo aliases (`DemoMode`, `DemoModeRequest`, `IVStep`, `IVBatchOccupied`, `IVDownstreamBusy`, and `IVCompletedBatches` under `XtsOverview`). Use the existing `remote` configuration. Mover 8 still reads ADS index 7 in all four mover families.

Run `node --test tests/iv-bag-demo.test.js` for the offline PLC scan simulation and HMI checks.
