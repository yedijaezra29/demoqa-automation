import { randomBytes } from 'node:crypto';

import type { APIRequestContext } from 'playwright';

import { APIAction, type APIReply } from '../../src/core/APIAction.ts';
import { APIAssert } from '../../src/core/APIAssert.ts';
import type {
  Book,
  Rejection,
  TokenResult,
} from '../../test-data/test-data.ts';

export interface Account {
  userName: string;
  password: string;
}

export interface ApiUser extends Account {
  id: string;
  token?: string;
}

const ACCOUNT = '/Account/v1';
const STORE = '/BookStore/v1';

export class BookStoreApi {
  private readonly created: ApiUser[] = [];

  constructor(private readonly request: APIRequestContext) {}

  /** Every account gets its own name, so runs at the same time do not collide. */
  newAccount(): Account {
    return {
      userName: `qa_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
      password: `Aa1!${randomBytes(9).toString('hex')}`,
    };
  }

  async listBooks(): Promise<APIReply> {
    return await APIAction.get(this.request, `${STORE}/Books`);
  }

  async createUser({ userName, password }: Account): Promise<APIReply> {
    const reply = await APIAction.post(this.request, `${ACCOUNT}/User`, {
      body: { userName, password },
    });
    // Recorded before any check, so a user is still deleted when the scenario fails.
    const { userID } = (reply.body ?? {}) as { userID?: string };
    if (userID) {
      this.created.push({ userName, password, id: userID });
    }
    return reply;
  }

  async addNewUser(): Promise<ApiUser> {
    const reply = await this.createUser(this.newAccount());
    await this.verifyUserCreated(reply);
    return this.created[this.created.length - 1];
  }

  async requestToken({ userName, password }: Account): Promise<APIReply> {
    return await APIAction.post(this.request, `${ACCOUNT}/GenerateToken`, {
      body: { userName, password },
    });
  }

  async signIn(user: ApiUser, expected: TokenResult): Promise<void> {
    const reply = await this.requestToken(user);
    await APIAssert.status(reply, 200);
    await APIAssert.field(reply, 'status', expected.status);
    await APIAssert.field(reply, 'result', expected.result);
    await APIAssert.fieldFilled(reply, 'token');
    user.token = (reply.body as { token: string }).token;
  }

  async addBooks(
    { id, token }: Pick<ApiUser, 'id' | 'token'>,
    isbns: string[],
  ): Promise<APIReply> {
    return await APIAction.post(this.request, `${STORE}/Books`, {
      token,
      body: { userId: id, collectionOfIsbns: isbns.map((isbn) => ({ isbn })) },
    });
  }

  async removeBook({ id, token }: ApiUser, isbn: string): Promise<void> {
    const reply = await APIAction.delete(this.request, `${STORE}/Book`, {
      token,
      body: { userId: id, isbn },
    });
    await APIAssert.status(reply, 204);
    await APIAssert.emptyBody(reply);
  }

  async deleteUser(user: ApiUser): Promise<void> {
    const reply = await APIAction.delete(
      this.request,
      `${ACCOUNT}/User/${user.id}`,
      { token: user.token },
    );
    await APIAssert.status(reply, 204);
    await APIAssert.emptyBody(reply);
    this.created.splice(this.created.indexOf(user), 1);
  }

  async deleteCreatedUsers(expected: TokenResult): Promise<void> {
    const errors: unknown[] = [];

    for (const user of [...this.created]) {
      try {
        if (!user.token) await this.signIn(user, expected);
        await this.deleteUser(user);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw errors[0];
  }

  async verifyBooks(reply: APIReply, books: Book[]): Promise<void> {
    await APIAssert.status(reply, 200);
    await APIAssert.field(
      reply,
      'books.isbn',
      books.map(({ isbn }) => isbn),
    );
    await APIAssert.field(
      reply,
      'books.title',
      books.map(({ title }) => title),
    );
  }

  async verifyUserCreated(reply: APIReply): Promise<void> {
    await APIAssert.status(reply, 201);
    await APIAssert.fieldFilled(reply, 'userID');
  }

  async verifyNewUser(reply: APIReply, userName: string): Promise<void> {
    await this.verifyUserCreated(reply);
    await APIAssert.field(reply, 'username', userName);
    await APIAssert.field(reply, 'books', []);
  }

  async verifyAuthorized(
    { userName, password }: Account,
    expected: boolean,
  ): Promise<void> {
    const reply = await APIAction.post(this.request, `${ACCOUNT}/Authorized`, {
      body: { userName, password },
    });
    await APIAssert.status(reply, 200);
    await APIAssert.body(reply, expected);
  }

  async verifyBooksAdded(reply: APIReply, isbns: string[]): Promise<void> {
    await APIAssert.status(reply, 201);
    await APIAssert.field(reply, 'books.isbn', isbns);
  }

  async verifyCollection(
    { id, token }: ApiUser,
    isbns: string[],
  ): Promise<void> {
    const reply = await APIAction.get(this.request, `${ACCOUNT}/User/${id}`, {
      token,
    });
    await APIAssert.status(reply, 200);
    await APIAssert.field(reply, 'books.isbn', isbns);
  }

  // The API answers 200 even when the login fails, so the body has to be checked too.
  async verifyNoToken(reply: APIReply, expected: TokenResult): Promise<void> {
    await APIAssert.status(reply, 200);
    await APIAssert.field(reply, 'status', expected.status);
    await APIAssert.field(reply, 'result', expected.result);
    await APIAssert.field(reply, 'token', null);
  }

  async verifyRejected(reply: APIReply, expected: Rejection): Promise<void> {
    await APIAssert.status(reply, expected.status);
    await APIAssert.field(reply, 'code', expected.code);
    await APIAssert.field(reply, 'message', expected.message);
  }
}
