import { executeCliEntry, runBackupCli } from "@/backup/cli";

await executeCliEntry({
  label: "exactis-backup",
  run: async () => runBackupCli(),
});
