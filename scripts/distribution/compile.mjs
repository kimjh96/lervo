// Compiles one TypeScript project with the native compiler of TypeScript 7. Every `build` and
// `typecheck` script calls it, so the compiler that makes shipped bytes is named in one place.
// The `typescript` package stays at 5 for the tools that need its JavaScript API (typescript-eslint
// and our own readers), because 7 no longer has that API. Both packages install a `tsc` command, so
// a script that called `tsc` would get whichever the package manager linked last.
// The path is written out because the package does not export its command.
import "../../node_modules/typescript-native/bin/tsc";
