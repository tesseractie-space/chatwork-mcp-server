import { McpServer, type RegisteredTool } from '@modelcontextprotocol/server';
import {
  acceptIncomingRequestParamsSchema,
  createRoomLinkParamsSchema,
  createRoomParamsSchema,
  createRoomTaskParamsSchema,
  deleteOrLeaveRoomParamsSchema,
  deleteRoomLinkParamsSchema,
  deleteRoomMessageParamsSchema,
  getRoomFileParamsSchema,
  getRoomLinkParamsSchema,
  getRoomMessageParamsSchema,
  getRoomParamsSchema,
  getRoomTaskParamsSchema,
  listMyTasksParamsSchema,
  listRoomFilesParamsSchema,
  listRoomMembersParamsSchema,
  listRoomMessagesParamsSchema,
  listRoomTasksParamsSchema,
  postRoomMessageParamsSchema,
  readRoomMessagesParamsSchema,
  rejectIncomingRequestParamsSchema,
  unreadRoomMessageParamsSchema,
  updateRoomLinkParamsSchema,
  updateRoomMembersParamsSchema,
  updateRoomMessageParamsSchema,
  updateRoomParamsSchema,
  updateRoomTasksStatusParamsSchema,
} from './schema';
import {
  acceptIncomingRequest,
  createRoom,
  createRoomLink,
  createRoomTask,
  deleteOrLeaveRoom,
  deleteRoomLink,
  deleteRoomMessage,
  getMe,
  getMyStatus,
  getRoom,
  getRoomFile,
  getRoomLink,
  getRoomMessage,
  getRoomTask,
  listContacts,
  listIncomingRequests,
  listMyTasks,
  listRoomFiles,
  listRoomMembers,
  listRoomMessages,
  listRooms,
  listRoomTasks,
  postRoomMessage,
  readRoomMessage,
  rejectIncomingRequest,
  unreadRoomMessage,
  updateRoom,
  updateRoomLink,
  updateRoomMembers,
  updateRoomMessage,
  updateRoomTaskStatus,
} from './toolCallbacks';

/**
 * 読み取り専用モードでも残すツール。Chatwork API を GET で呼ぶものだけを並べる。
 *
 * `annotations.readOnlyHint` では判定しない。`list_room_messages`（未取得分だけを返す
 * 既定の挙動が Chatwork 側の取得位置を進める）と `get_room_file`（ダウンロード URL を
 * 発行できる）は GET でも readOnlyHint を付けていないため、それを基準にすると
 * メッセージすら読めなくなる。許可リストにしているのは、ツールが増えたときに
 * 読み取り専用モードで書き込み系が漏れて公開されないようにするため。
 */
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'get_me',
  'get_my_status',
  'list_my_tasks',
  'list_contacts',
  'list_rooms',
  'get_room',
  'list_room_members',
  'list_room_messages',
  'get_room_message',
  'list_room_tasks',
  'get_room_task',
  'list_room_files',
  'get_room_file',
  'get_room_link',
  'list_incoming_requests',
]);

/**
 * `CHATWORK_READ_ONLY` の値を解釈する。未設定・空は false（既定はすべてのツールを公開）。
 *
 * 書き込みを止めるための設定なので、`yes` のような解釈できない値を黙って false に
 * 倒さず、例外にして起動（Workers ではリクエスト）を失敗させる。
 */
export const parseReadOnly = (raw: string | undefined): boolean => {
  switch (raw?.trim().toLowerCase()) {
    case undefined:
    case '':
    case 'false':
    case '0':
      return false;
    case 'true':
    case '1':
      return true;
    default:
      throw new Error(
        `CHATWORK_READ_ONLY の値が不正です: ${raw}（'true' / '1' / 'false' / '0' のいずれか）`,
      );
  }
};

export interface CreateServerOptions {
  /** true なら {@link READ_ONLY_TOOL_NAMES} 以外のツールを公開しない。既定は false */
  readOnly?: boolean;
}

export function createServer({ readOnly = false }: CreateServerOptions = {}) {
  const server = new McpServer({
    name: 'Chatwork',
    version: __PACKAGE_VERSION__,
  });

  if (readOnly) {
    // 31 箇所の登録を条件分岐で包む代わりに、登録した直後に取り除く。
    // 接続前なので remove() による tools/list_changed の通知は飛ばない
    const registerTool = server.registerTool.bind(server) as (
      name: string,
      ...rest: unknown[]
    ) => RegisteredTool;
    server.registerTool = ((name: string, ...rest: unknown[]) => {
      const tool = registerTool(name, ...rest);
      if (!READ_ONLY_TOOL_NAMES.has(name)) {
        tool.remove();
      }
      return tool;
    }) as typeof server.registerTool;
  }

  server.registerTool(
    'get_me',
    {
      description: '自分自身の情報を取得します。',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getMe,
  );
  server.registerTool(
    'get_my_status',
    {
      description:
        '自分の未読数、自分宛ての未読の数、未完了タスク数を取得します。',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getMyStatus,
  );
  server.registerTool(
    'list_my_tasks',
    {
      description: '自分のタスク一覧を最大100件まで取得します。',
      inputSchema: listMyTasksParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listMyTasks,
  );
  server.registerTool(
    'list_contacts',
    {
      description: '自分のコンタクト一覧を取得します。',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listContacts,
  );
  server.registerTool(
    'list_rooms',
    {
      description: 'チャット一覧を取得します。',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listRooms,
  );
  server.registerTool(
    'create_room',
    {
      description: '新しいグループチャットを作成します。',
      inputSchema: createRoomParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    createRoom,
  );
  server.registerTool(
    'get_room',
    {
      description: 'チャットの情報（名前、アイコン、種類など）を取得します。',
      inputSchema: getRoomParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getRoom,
  );
  server.registerTool(
    'update_room',
    {
      description: 'チャットの情報（名前、アイコンなど）を変更します。',
      inputSchema: updateRoomParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    updateRoom,
  );
  server.registerTool(
    'delete_or_leave_room',
    {
      description:
        'グループチャットを退席、または削除します。グループチャットを退席すると、このグループチャットにある自分が担当者のタスク、および自分が送信したファイルがすべて削除されます。グループチャットを削除すると、このグループチャットにあるメッセージ、タスク、ファイルがすべて削除されます。（一度削除すると元に戻せません。）',
      inputSchema: deleteOrLeaveRoomParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    deleteOrLeaveRoom,
  );
  server.registerTool(
    'list_room_members',
    {
      description: 'チャットのメンバー一覧を取得します。',
      inputSchema: listRoomMembersParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listRoomMembers,
  );
  server.registerTool(
    'update_room_members',
    {
      description: 'チャットのメンバーを一括で変更します。',
      inputSchema: updateRoomMembersParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    updateRoomMembers,
  );
  server.registerTool(
    'list_room_messages',
    {
      description: 'チャットのメッセージ一覧を最大100件まで取得します。',
      inputSchema: listRoomMessagesParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    listRoomMessages,
  );
  server.registerTool(
    'post_room_message',
    {
      description: 'チャットに新しいメッセージを投稿します。',
      inputSchema: postRoomMessageParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    postRoomMessage,
  );
  server.registerTool(
    'read_room_messages',
    {
      description: 'チャットのメッセージを既読にします。',
      inputSchema: readRoomMessagesParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    readRoomMessage,
  );
  server.registerTool(
    'unread_room_message',
    {
      description: 'チャットのメッセージを未読にします。',
      inputSchema: unreadRoomMessageParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    unreadRoomMessage,
  );
  server.registerTool(
    'get_room_message',
    {
      description: 'チャットのメッセージを取得します。',
      inputSchema: getRoomMessageParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getRoomMessage,
  );
  server.registerTool(
    'update_room_message',
    {
      description: 'チャットのメッセージを更新します。',
      inputSchema: updateRoomMessageParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    updateRoomMessage,
  );
  server.registerTool(
    'delete_room_message',
    {
      description: 'チャットのメッセージを削除します。',
      inputSchema: deleteRoomMessageParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    deleteRoomMessage,
  );
  server.registerTool(
    'list_room_tasks',
    {
      description: 'チャットのタスク一覧を最大100件まで取得します。',
      inputSchema: listRoomTasksParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listRoomTasks,
  );
  server.registerTool(
    'create_room_task',
    {
      description: 'チャットに新しいタスクを追加します。',
      inputSchema: createRoomTaskParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    createRoomTask,
  );
  server.registerTool(
    'get_room_task',
    {
      description: 'チャットのタスクの情報を取得します。',
      inputSchema: getRoomTaskParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getRoomTask,
  );
  server.registerTool(
    'update_room_task_status',
    {
      description: 'チャットのタスクの完了状態を変更します。',
      inputSchema: updateRoomTasksStatusParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    updateRoomTaskStatus,
  );
  server.registerTool(
    'list_room_files',
    {
      description: 'チャットのファイル一覧を最大100件まで取得します。',
      inputSchema: listRoomFilesParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listRoomFiles,
  );
  server.registerTool(
    'get_room_file',
    {
      description: 'チャットのファイルの情報を取得します。',
      inputSchema: getRoomFileParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    getRoomFile,
  );
  server.registerTool(
    'get_room_link',
    {
      description: 'チャットへの招待リンクを取得します。',
      inputSchema: getRoomLinkParamsSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    getRoomLink,
  );
  server.registerTool(
    'create_room_link',
    {
      description:
        'チャットへの招待リンクを作成します。すでに招待リンクが作成されている場合は400エラーを返します。',
      inputSchema: createRoomLinkParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    createRoomLink,
  );
  server.registerTool(
    'update_room_link',
    {
      description:
        'チャットへの招待リンクを変更します。招待リンクが無効になっている場合は400エラーを返します。',
      inputSchema: updateRoomLinkParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    updateRoomLink,
  );
  server.registerTool(
    'delete_room_link',
    {
      description:
        'チャットへの招待リンクを削除します。招待リンクが無効になっている場合は400エラーを返します。',
      inputSchema: deleteRoomLinkParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    deleteRoomLink,
  );
  server.registerTool(
    'list_incoming_requests',
    {
      description: '自分へのコンタクト承認依頼一覧を最大100件まで取得します。',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    listIncomingRequests,
  );
  server.registerTool(
    'accept_incoming_request',
    {
      description: '自分へのコンタクト承認依頼を承認します。',
      inputSchema: acceptIncomingRequestParamsSchema,
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    acceptIncomingRequest,
  );
  server.registerTool(
    'reject_incoming_request',
    {
      description: '自分へのコンタクト承認依頼を拒否します。',
      inputSchema: rejectIncomingRequestParamsSchema,
      annotations: {
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    rejectIncomingRequest,
  );

  return server;
}
