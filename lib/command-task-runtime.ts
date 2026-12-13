import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Auth from "./_core/auth";
import { CommandError, CommandTaskClient, createCommandTransport } from "./command-task-client";
import { mcDeviceSessions } from "./mc-device-session-runtime";

export async function commandSession() {
  const generation = Auth.getAuthGeneration();
  // MC alone supplies the owner. A separate CC account/display cache is neither
  // MC authority nor a cross-project identity to compare with that server owner.
  const session = await mcDeviceSessions.session();
  if (generation !== Auth.getAuthGeneration()) throw new CommandError("auth");
  return session;
}
export const commandTransport = createCommandTransport({ session: commandSession });
export const commandTasks = new CommandTaskClient(AsyncStorage, commandTransport);
