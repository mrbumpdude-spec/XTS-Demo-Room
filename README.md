# XTS Demo Room

TwinCAT solution for an eight-mover XTS demo with a PLC application and a TwinCAT HMI operator overview.

Open `Base Project.sln` in TwinCAT XAE 3.1.4026.28. Install the required Beckhoff XTS and motion components and restore the TwinCAT HMI NuGet packages from `TcHmiProject1/packages.config`. The target routes, hardware configuration, and runtime licenses must match the installation.

Use XAE Live View for workstation testing. When publishing the HMI to the same IPC as the PLC, select the `remote` server configuration. It connects to the local PLC at ADS port 851. Create a publish profile and configure HMI Server users and certificates for the target installation. Start with read-only feedback checks before testing operator commands.

The repository includes the solution, PLC and hardware configuration, HMI source and mappings, and the mover-mapping export repair utility. Package caches, generated runtime files, local licenses, and private server data are excluded.
