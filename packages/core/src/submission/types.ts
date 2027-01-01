import type {
  SubmissionRequestSchema,
  SubmissionSchema,
} from './SubmissionSchema.ts';

export type ISubmission = typeof SubmissionSchema.Type;
export type ISubmissionRequest = typeof SubmissionRequestSchema.Type;

export type ISubmissionSession = {
  /** Read the attached Node's durable original submissions, newest first. */
  readonly readSubmissions?: (
    request: ISubmissionRequest,
  ) => Promise<readonly ISubmission[]>;
};
