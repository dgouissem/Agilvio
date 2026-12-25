import { Pipe, type PipeTransform } from '@angular/core';

/** How people write a ticket's number: #1234 where the tool numbers its tickets, the key as it is (ABC-12) where it has keys. */
@Pipe({ name: 'ticketNumber' })
export class TicketNumberPipe implements PipeTransform {
  transform(id: string): string {
    return /^\d+$/.test(id) ? `#${id}` : id;
  }
}
