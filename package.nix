{
  pkgs,
  lib,
}: let
  src = ./.;
  deps = pkgs.stdenvNoCC.mkDerivation {
    name = "hoenn-dashboard-deps";
    src = lib.fileset.toSource {
      root = src;
      fileset = lib.fileset.unions [(src + "/package.json") (src + "/bun.lock")];
    };
    nativeBuildInputs = [pkgs.bun pkgs.cacert];
    buildCommand = ''
      export HOME=$TMPDIR
      cp $src/{package.json,bun.lock} .
      bun install --frozen-lockfile --ignore-scripts
      mv node_modules $out
    '';
    outputHashMode = "recursive";
    outputHash = "sha256-bjywr4C7o/PXWzUrsG6z9l8Db4A5JwAHKr3FZUBII5s=";
  };
in
  pkgs.runCommand "hoenn-dashboard" {nativeBuildInputs = [pkgs.nodejs pkgs.bun];} ''
    cp -r ${src} app
    chmod -R u+w app
    cd app
    cp -r ${deps} node_modules
    chmod -R u+w node_modules
    patchShebangs node_modules
    bun run format:check
    bun run lint
    bun run typecheck
    bun test
    bun run build
    mkdir $out
    cp -r dist server.ts agents.ts collect.py $out/
  ''
