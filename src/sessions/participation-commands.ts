import type { CommandHandlers } from '../commands/user-command-execution.js';
import {
  decideRequest,
  requestSeat,
  type DecisionInput,
  type SeatRequestInput,
} from './participation-core.js';

/** Durable participation commands (actions stored on the receipt). */
export const PARTICIPATION_ACTIONS = {
  request: 'session.request',
  decide: 'session.decide',
} as const;

export interface RequestCommandInput {
  sessionId: string;
  request: SeatRequestInput;
}

export interface DecideCommandInput {
  sessionId: string;
  requestId: string;
  decision: DecisionInput;
}

export const participationHandlers: CommandHandlers = {
  [PARTICIPATION_ACTIONS.request]: (tx, actorId, input, now) => {
    const { sessionId, request } = input as RequestCommandInput;
    return requestSeat(tx, actorId, sessionId, request, now);
  },
  [PARTICIPATION_ACTIONS.decide]: (tx, actorId, input, now) => {
    const { sessionId, requestId, decision } = input as DecideCommandInput;
    return decideRequest(tx, actorId, sessionId, requestId, decision, now);
  },
};
