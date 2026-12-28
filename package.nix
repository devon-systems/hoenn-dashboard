{
  buildNpmPackage,
  importNpmLock,
  bun,
}:
buildNpmPackage {
  name = "hoenn-dashboard";
  src = ./.;
  npmDeps = importNpmLock {npmRoot = ./.;};
  npmConfigHook = importNpmLock.npmConfigHook;
  nativeBuildInputs = [bun];

  preBuild = ''
    bun run format:check
    bun run lint
    bun run typecheck
    bun test
  '';

  installPhase = ''
    mkdir $out
    cp -r dist server.ts agents.ts collect.py $out/
  '';
}
