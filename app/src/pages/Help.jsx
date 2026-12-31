import React from 'react';
import PageBand from '../components/PageBand.jsx';

// Help & privacy: how booking works, the rules, and what the app stores about people.
export default function Help() {
  return (
    <section>
      <PageBand title="Help & privacy" subtitle="How Room Booking works and what it keeps about you" />
      <div className="page help-page">
        <section className="block">
          <h2>Booking a room</h2>
          <ul>
            <li>Rooms can be booked in 15-minute steps, from 15 minutes to 2 hours, between 09:00 and 20:00 IST on working days.</li>
            <li>A room can't be double-booked, and a person can't be in two meetings at the same time.</li>
            <li>Invited people accept or decline; only accepted time counts in reports.</li>
            <li>15 minutes before the start the host is asked "Are you using the room?". With no answer, the room is released 15 minutes after the start so others can use it.</li>
            <li>Choose <strong>Create a Zoho Meeting</strong> to get an online meeting link. It is added to everyone's Zoho Calendar.</li>
          </ul>
        </section>
        <section className="block">
          <h2>Your Zoho account</h2>
          <p>
            Open your profile (your initials, bottom-left on a computer or top-right on a phone) and choose <strong>Connect my Zoho account</strong>. Your bookings then go into your own Zoho Calendar and
            you host your own Zoho Meetings, so invitations come from you. You can disconnect at any time; access is removed at Zoho too.
          </p>
        </section>
        <section className="block">
          <h2>What the app keeps</h2>
          <ul>
            <li>Your name, work email and Zoho user ID (from the company directory), to show who booked what.</li>
            <li>Bookings, who was invited and their answers, and an activity log of changes (who changed what and when) for one year.</li>
            <li>If you connect your Zoho account: an encrypted access token, used only to create and update your bookings&apos; calendar events and meetings.</li>
            <li>Notifications are sent by Zoho Cliq and email. Delivered notification records are removed after 30 days.</li>
          </ul>
          <p className="muted small">Data is stored in the company&apos;s database for this app and is visible to app administrators. Ask an administrator to correct or remove your data.</p>
        </section>
        <section className="block">
          <h2>Need help?</h2>
          <p>Contact your Room Booking administrator, or message <strong>RoomBot</strong> in Zoho Cliq.</p>
        </section>
      </div>
    </section>
  );
}
