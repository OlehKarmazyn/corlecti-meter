import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteKey, KeyError } from "../../src/secrets/index.js";

// `deleteKey` tells "there was no item" (false, as before) from "security failed" (a KeyError): uninstall must not say the
// key is gone while it is still in the Keychain.

const env = { USER: "you" };
const failing = (error: Error) => async () => {
  throw error;
};

test("deleteKey: security exit status 44 is 'no such item': false", async () => {
  const exec = failing(
    Object.assign(new Error("/usr/bin/security delete-generic-password failed"), { code: 44 }),
  );
  assert.equal(await deleteKey({ account: "default", env, exec }), false);
});

test("deleteKey: the text of security's own 'item could not be found' is 'no such item' as well", async () => {
  const exec = failing(
    new Error("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain."),
  );
  assert.equal(await deleteKey({ account: "default", env, exec }), false);
});

test("deleteKey: any other failure is a KeyError that names the account and carries nothing security said", async () => {
  for (const error of [
    Object.assign(new Error("security failed: mmap_test_fake in stderr"), { code: 1 }),
    Object.assign(new Error("spawn /usr/bin/security ENOENT mmap_test_fake"), { code: "ENOENT" }),
    new Error("User interaction is not allowed. mmap_test_fake"),
  ]) {
    await assert.rejects(
      deleteKey({ account: "public", env, exec: failing(error) }),
      (thrown: unknown) =>
        thrown instanceof KeyError &&
        /could not delete the Keychain item of account "public"/.test(thrown.message) &&
        !thrown.message.includes("mmap_test_fake"),
      error.message,
    );
  }
});

test("deleteKey: the account in the message of a failure is the Keychain account, the user name for default", async () => {
  const exec = failing(Object.assign(new Error("failed"), { code: 1 }));
  await assert.rejects(
    deleteKey({ account: "default", env, exec }),
    (thrown: unknown) => thrown instanceof KeyError && /account "you"/.test(thrown.message),
  );
});
