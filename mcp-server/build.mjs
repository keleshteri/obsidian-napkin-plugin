import esbuild from "esbuild";
import process from "process";

const watch = process.argv.includes("--watch");

const ctx = await esbuild.context({
	entryPoints: ["src/index.ts"],
	bundle: true,
	platform: "node",
	target: "node18",
	format: "esm",
	outfile: "dist/index.js",
	banner: { js: "#!/usr/bin/env node" },
	sourcemap: watch ? "inline" : false,
	logLevel: "info",
	external: [],
});

if (watch) {
	await ctx.watch();
	console.log("Watching for changes...");
} else {
	await ctx.rebuild();
	await ctx.dispose();
}
