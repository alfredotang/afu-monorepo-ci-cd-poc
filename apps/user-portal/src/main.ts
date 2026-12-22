import { formatVersion } from "@poc/shared-utils";
import { banner, footer } from "@poc/ui-kit";

console.log(banner("User Portal"));
console.log(formatVersion("user-portal", process.env.APP_VERSION ?? "dev"));
console.log(footer("bye"));
console.log(`started at ${new Date().toISOString()}`);
console.log(`node ${process.version}`);
console.log(`platform ${process.platform}/${process.arch}`);
console.log(`pid ${process.pid}`);
console.log(`Iron Man Is Back`);
