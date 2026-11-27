{ ... }:

{
  languages.javascript = {
    enable = true;
    lsp.enable = false;
    pnpm.enable = true;
  };

  git-hooks.hooks = {
    prettier = {
      enable = true;
      settings = {
        binPath = "./node_modules/.bin/prettier";
        write = true;
        list-different = false;
      };
    };

    eslint = {
      enable = true;
      settings = {
        binPath = "./node_modules/.bin/eslint";
        extensions = "\\.(ts|mts|cts|js|mjs|cjs)$";
      };
    };

    typecheck = {
      enable = true;
      name = "typecheck";
      entry = "pnpm exec tsc --noEmit";
      language = "system";
      pass_filenames = false;
      files = "\\.(ts|json)$";
    };

    tests = {
      enable = true;
      name = "tests";
      entry = "pnpm test";
      language = "system";
      pass_filenames = false;
      stages = [ "pre-push" ];
    };
  };
}
