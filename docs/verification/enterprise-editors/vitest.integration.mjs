export default {
  test: {
    include: [
      'packages/{business-process-core,business-finance-core,calculation-core}/**/*.test.ts',
      'docs/verification/enterprise-editors/workspace-fixture.test.ts',
    ],
    maxWorkers: 1,
  },
};
