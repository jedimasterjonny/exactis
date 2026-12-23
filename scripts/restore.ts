import { executeCliEntry, runRestoreCli } from "@/backup/cli";

await executeCliEntry({
  label: "exactis-restore",
  run: async () => runRestoreCli(),
});
