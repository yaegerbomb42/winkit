export type RecipeId =
  | "static"
  | "vite-react"
  | "nextjs"
  | "vue"
  | "svelte"
  | "astro"
  | "express"
  | "flask";
export type Recipe = {
  recipeId: RecipeId;
  installCmd: string;
  devCmd: string;
  defaultPort: number;
  supported: true;
  tree?: string;
};
export type Snapshot = {
  files: string[];
  packageJson?: {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  requirements?: string;
};
export function detectExecutionRecipe(
  s: Snapshot,
): Recipe | { supported: false; reasonIfUnsupported: string } {
  const has = (name: string) => s.files.includes(name),
    d = { ...s.packageJson?.dependencies, ...s.packageJson?.devDependencies },
    scripts = s.packageJson?.scripts;
  const no = (reasonIfUnsupported: string) => ({
    supported: false as const,
    reasonIfUnsupported,
  });
  const yes = (
    recipeId: RecipeId,
    defaultPort: number,
    devCmd: string,
    installCmd = has("package-lock.json")
      ? "npm ci --ignore-scripts"
      : "npm install --ignore-scripts",
  ): Recipe => ({ supported: true, recipeId, defaultPort, devCmd, installCmd });
  if (s.files.some((f) => /\.(sln|csproj)$/.test(f)))
    return no(
      ".NET requires a different guest image. Choose a web app repository.",
    );
  if (has("Cargo.toml") && !s.packageJson)
    return no("Rust is not provisioned. Use a supported web stack.");
  if (d.next)
    return yes(
      "nextjs",
      3000,
      "./node_modules/.bin/next dev -H 0.0.0.0 -p 3000",
    );
  if (d.astro)
    return yes(
      "astro",
      4321,
      "./node_modules/.bin/astro dev --host 0.0.0.0 --port 4321",
    );
  if (d.nuxt)
    return yes(
      "vue",
      3000,
      "./node_modules/.bin/nuxt dev --host 0.0.0.0 --port 3000",
    );
  if (d.vite || d["@sveltejs/kit"]) {
    if (!d.svelte && !d["@sveltejs/kit"] && !d.vue && !d.react)
      return no("Vite needs a recognized React, Vue or Svelte dependency.");
    return yes(
      d.svelte || d["@sveltejs/kit"] ? "svelte" : d.vue ? "vue" : "vite-react",
      5173,
      "./node_modules/.bin/vite --host 0.0.0.0 --port 5173",
    );
  }
  if (d.vue && d["@vue/cli-service"])
    return yes(
      "vue",
      8080,
      "./node_modules/.bin/vue-cli-service serve --host 0.0.0.0",
    );
  if (d.express) {
    if (!scripts?.start && !has("server.js"))
      return no("Express needs a start script or server.js.");
    return yes(
      "express",
      3000,
      scripts?.start ? "npm start" : "node server.js",
    );
  }
  if (has("app.py") && /^flask\b/im.test(s.requirements || ""))
    return yes(
      "flask",
      5000,
      "python -m flask --app app run --host 0.0.0.0 --port 5000",
      "python -m pip install -r requirements.txt",
    );
  if (d.react || d.svelte || d.vue)
    return no("Add a Vite dependency and a root app entry point.");
  if (has("index.html"))
    return yes("static", 4173, "python -m http.server 4173", "true");
  return no(
    "No supported root project. Provide index.html, a supported package.json, or app.py with Flask in requirements.txt.",
  );
}
export function githubSlug(raw: string) {
  const m =
    /^https:\/\/github\.com\/([a-z0-9-]{1,39})\/([a-z0-9_][\w.-]{0,99})\/?$/i.exec(
      raw,
    );
  if (!m) throw Error("Use https://github.com/owner/repo");
  return m[1] + "/" + m[2].replace(/\.git$/, "");
}
