import { dataDirectory } from "@swipt/api/file-system";

export interface Account {
  email: string;
  password: string;
}

export const readAccounts = async (): Promise<Account[]> => {
  try {
    return JSON.parse(
      await dataDirectory.file("accounts.json").text(),
    ) as Account[];
  } catch {
    return [];
  }
};

export const writeAccounts = (accounts: Account[]) =>
  dataDirectory.file("accounts.json").write(JSON.stringify(accounts));

export const findAccount = async (email: string): Promise<Account | undefined> => {
  const target = email.toLowerCase();
  return (await readAccounts()).find((it) => it.email.toLowerCase() === target);
};

export const saveAccount = async (account: Account): Promise<void> => {
  const target = account.email.toLowerCase();
  const existing = await readAccounts();
  await writeAccounts([
    ...existing.filter((it) => it.email.toLowerCase() !== target),
    account,
  ]);
};

export const deleteAccount = async (email: string): Promise<void> => {
  const target = email.toLowerCase();
  const existing = await readAccounts();
  await writeAccounts(
    existing.filter((it) => it.email.toLowerCase() !== target),
  );
};
