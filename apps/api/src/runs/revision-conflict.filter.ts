import { ArgumentsHost, Catch, ConflictException, type ExceptionFilter } from '@nestjs/common';
import { RevisionConflictError } from './ports';

/**
 * A lost race, told to the client as a lost race.
 *
 * `RunStore.save` refuses a write whose document has moved on, and `RunsService`
 * re-reads and re-applies before giving up — so reaching here means several
 * attempts in a row were beaten. That is a real answer and it has a status:
 * **409**, which says *the state changed under you, read it again and repeat*.
 *
 * Without this the same event is a 500, and the two are not interchangeable to a
 * machine client. An executor that retries a 500 is guessing; one that retries a
 * 409 is doing what the status told it to. The outcome ruled out either way is
 * the original defect — a 200 over a write that did not happen.
 *
 * Declared with `@UseFilters` on the controller rather than registered globally:
 * this maps one error the runs routes can raise, and a global filter would make
 * a shared surface out of a local concern.
 */
@Catch(RevisionConflictError)
export class RevisionConflictFilter implements ExceptionFilter<RevisionConflictError> {
  catch(exception: RevisionConflictError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{
      status: (code: number) => { json: (body: unknown) => void };
    }>();

    const conflict = new ConflictException(
      'The run changed while this request was being applied. Read it again and repeat.',
    );

    response.status(conflict.getStatus()).json({
      ...(conflict.getResponse() as object),
      // Which document, never the revision numbers: which one is useful to a
      // client, and how many times it has been written is internal.
      detail: `${exception.collection} ${exception.id}`,
    });
  }
}
