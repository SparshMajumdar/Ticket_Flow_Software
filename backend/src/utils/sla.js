/**
 * SLA calculation utilities shared across ticket services and repositories.
 */

function getSlaMinutesForPriority(priority) {
  switch (priority) {
    case 'Critical':
      return 60;
    case 'High':
      return 120;
    case 'Medium':
      return 240;
    case 'Low':
      return 480;
    default:
      return 240;
  }
}

function calculateSla(ticket, referenceNow) {
  if (!ticket || !ticket.sla || !ticket.sla.deadline) return ticket;
  const now = typeof referenceNow === 'number' ? referenceNow : Date.now();
  const deadline = new Date(ticket.sla.deadline).getTime();
  const diffMinutes = Math.round((deadline - now) / 60000);

  let state = 'Safe';
  if (diffMinutes < 0) {
    state = 'Overdue';
  } else if (diffMinutes <= 120) {
    state = 'At Risk';
  }

  return {
    ...ticket,
    sla: {
      ...ticket.sla,
      minutesRemaining: diffMinutes,
      state
    }
  };
}

module.exports = {
  getSlaMinutesForPriority,
  calculateSla
};

