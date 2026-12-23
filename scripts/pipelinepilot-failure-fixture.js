const fixtures = {
  test: [
    "FAIL src/services/escalation.test.js",
    "AssertionError [ERR_ASSERTION]: expected escalation level 2, received 1",
    "  at overdue tickets should advance to the next escalation level"
  ],
  dependency: [
    "npm error code ERESOLVE",
    "npm error ERESOLVE could not resolve peer dependency",
    "npm error Conflicting peer dependency: example-peer@2.x"
  ],
  build: [
    "Build failed: unable to compile application bundle",
    "Error: Cannot resolve module '../services/escalationPolicy'",
    "  at backend/src/routes/tickets.js"
  ],
  lint: [
    "backend/src/routes/tickets.js",
    "  42:9  error  'reqeust' is not defined  no-undef",
    "✖ 1 problem (1 error, 0 warnings)"
  ],
  unknown: [
    "Error: worker process exited unexpectedly",
    "No matching signature found in the final 20 log lines",
    "Exit code: 1"
  ]
};

const failureType = process.env.FAILURE_TYPE;
if (!Object.hasOwn(fixtures, failureType)) {
  console.error(`Unsupported FAILURE_TYPE: ${failureType ?? "(missing)"}`);
  console.error(`Expected one of: ${Object.keys(fixtures).join(", ")}`);
  process.exit(2);
}

console.log(`PipelinePilot fixture: ${failureType}`);
console.error(fixtures[failureType].join("\n"));
process.exitCode = 1;
