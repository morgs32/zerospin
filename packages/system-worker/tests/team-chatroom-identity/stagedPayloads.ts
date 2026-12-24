// Captured from the Session journal in sendMessage.spec.ts. Compare byte for
// byte in Node and submit those same bytes through the workerd socket.
export const stagedPayloads = {
  user_alice: String.raw`{"messageId":"msg_alice","senderUserId":"user_alice","body":"Hello Red","attachments":"[{\"assetId\":\"note.txt\"}]"}`,
  user_bob: String.raw`{"messageId":"msg_bob","senderUserId":"user_bob","body":"Hello Red","attachments":"[{\"assetId\":\"note.txt\"}]"}`,
} as const;
