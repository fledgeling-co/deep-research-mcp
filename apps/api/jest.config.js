// Plain .js config on purpose: a jest.config.ts silently drags ts-node into the
// workspace (BP §15). Transform is @swc/jest — never ts-jest — with decorator
// metadata or Nest DI silently fails to resolve.
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  // Probes for a real MongoDB once, before any worker forks, and publishes the
  // answer on process.env so the Mongo suites can decide at collection time
  // whether to register or skip — and say which, out loud. See the file, and
  // spec-DOS-run-persistence D5.
  globalSetup: '<rootDir>/test/mongo-available.setup.js',
  // `apps/admin`'s client modules open with `import 'server-only'`, whose
  // default entry throws by design so a Server Component cannot be pulled into
  // a client bundle. `test/admin-hop.spec.ts` imports that real client on
  // purpose — driving a stand-in would prove nothing about the hop — so the
  // marker resolves to an empty module here, exactly as it does under
  // `apps/admin`'s own vitest. `next build` still resolves the throwing entry.
  moduleNameMapper: {
    '^server-only$': '<rootDir>/test/server-only-stub.ts',
  },
  transform: {
    '^.+\\.ts$': [
      '@swc/jest',
      {
        jsc: {
          target: 'es2022',
          parser: { syntax: 'typescript', decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          keepClassNames: true,
        },
        module: { type: 'commonjs' },
      },
    ],
  },
  coverageProvider: 'v8',
  testEnvironmentOptions: { globalsCleanup: 'on' },
};
