import { robotsFile } from "@/lib/server/crawl-files";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const dynamic = "force-dynamic";

export default () => robotsFile(publicUrlFromEnv());
