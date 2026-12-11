#!/usr/bin/env node
// The command's entry point. It checks the Node.js version before the real program (cli.js) is loaded, so an
// old Node prints one clear message instead of a syntax or import error.
//
// Keep this file to old syntax (var, function, string concatenation): it has to parse on old versions of Node.
// No arrow functions, template strings, let/const, classes, async, optional chaining or import statements.
// test/bin.test.ts checks this.

(function () {
  var MIN_MAJOR = 22;
  var found = process.versions.node;
  var major = Number(found.split('.')[0]);
  if (!(major >= MIN_MAJOR)) {
    process.stderr.write(
      'launch-doctor needs Node.js ' +
        MIN_MAJOR +
        ' or newer, but this is Node.js ' +
        found +
        '.\n' +
        'Update it from https://nodejs.org/en/download, or with a version manager: nvm install ' +
        MIN_MAJOR +
        ' (or fnm install ' +
        MIN_MAJOR +
        ').\n'
    );
    process.exit(1);
  }
  var path = require('path');
  var url = require('url');
  // import() written inside a Function, so this file still parses where import() is not known.
  var load = new Function('specifier', 'return import(specifier)');
  load(url.pathToFileURL(path.join(__dirname, 'cli.js')).href).catch(function (err: Error) {
    process.stderr.write('launch-doctor could not start: ' + ((err && err.stack) || err) + '\n');
    process.exit(2);
  });
})();
