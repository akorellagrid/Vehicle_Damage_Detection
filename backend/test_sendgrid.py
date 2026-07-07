import os
from sendgrid import SendGridAPIClient #type: ignore
from sendgrid.helpers.mail import Mail #type: ignore

SENDGRID_API_KEY = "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"

message = Mail(
    from_email="vehdetection@gmail.com",
    to_emails="manojkandula2005@gmail.com",
    subject="Sending with Twilio SendGrid is Fun",
    html_content="<strong>and easy to do anywhere, even with Python</strong>",
)

try:
    sg = SendGridAPIClient(SENDGRID_API_KEY)
    response = sg.send(message)
    print("Status code:", response.status_code)
    print("Body:", response.body)
    print("Headers:", response.headers)
except Exception as e:
    # sendgrid raises an HTTP error with .body / .status_code on the exception
    body = getattr(e, "body", None) or getattr(e, "message", str(e))
    print("Error:", body)
