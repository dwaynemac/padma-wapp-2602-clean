export const describeIfSocketTestsEnabled = process.env.RUN_SOCKET_TESTS === "1" ? describe : describe.skip;
