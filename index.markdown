---
title: Design and Economics
layout: home
stylesheet: assets/toolkit.css
wrapper_class: toolkit-page
---
<div class="hero">
<div class="main-copy">Design and Economics is a programme of activities pulling together various threads around how <span class="red">design</span> and <span class="red">economics</span> connect, conflict, and shape each other.</div>
</div>
<section class="feature feature--dark" id="toolkit">
<div class="feature-text">
<h2>We’re developing a toolkit for exploring economic interventions.</h2>
<ol class="step-list">
<li><span>1</span>Uncovering</li>
<li><span>2</span>Reframing</li>
<li><span>3</span>Acting</li>
</ol>
<div class="hero-actions">
<form class="hero-signup embeddable-buttondown-form" action="https://buttondown.email/api/emails/embed-subscribe/designandeconomics" method="post" target="popupwindow" onsubmit="window.open('https://buttondown.email/designandeconomics', 'popupwindow')">
<label for="home-email" class="visually-hidden">Email address</label>
<input type="email" name="email" id="home-email" placeholder="Your email address" autocomplete="email" required>
<button type="submit" class="button">Join the mailing list</button>
</form>
<a class="text-link" href="/toolkit#tools">See how it works</a>
</div>
</div>
<figure class="feature-image">
<img src="assets/images/drivers-fan.png" alt="The Drivers cards fanned out, with Productivity on top">
</figure>
</section>
<section class="feature feature--red feature--flip" id="resources">
<div class="feature-text">
<h2>A curated library of books, videos and other materials.</h2>
<p class="feature-lede">If you have relevant reading, viewing or listening to share, please send it to&nbsp;us.</p>
<div class="hero-actions">
<a class="button on-red" href="/resources">
Browse the resources
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>
</a>
<a class="text-link" href="/resources#suggest">Suggest a resource</a>
</div>
</div>
{% assign book_covers = site.data.resources.book_covers %}
{% if book_covers and book_covers.size >= 4 %}
<figure class="feature-image book-pile-figure">
{% assign half = book_covers.size | plus: 1 | divided_by: 2 %}
<a class="book-pile" href="/resources#books" aria-label="Browse the books in our resources library">
<span class="pile-row">{% for c in book_covers limit: half %}<img src="{{ c.src }}" alt="" loading="lazy" style="--ratio: {{ c.ratio }}">{% endfor %}</span>
<span class="pile-row">{% for c in book_covers offset: half %}<img src="{{ c.src }}" alt="" loading="lazy" style="--ratio: {{ c.ratio }}">{% endfor %}</span>
</a>
</figure>
{% else %}
<figure class="feature-image screenshot">
<a href="/resources"><img src="assets/images/resources.png" alt="Screenshot of a Miro board about design and economics" loading="lazy"></a>
</figure>
{% endif %}
</section>
<section class="feature feature--paper" id="community">
<div class="feature-text">
<h2>Connect with the Design and Economics community.</h2>
<p class="feature-lede">Join the Design and Economics Group on LinkedIn for discussions and resource sharing.</p>
<div class="hero-actions">
<a class="button" href="https://www.linkedin.com/groups/12986178/">
Join the LinkedIn group
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>
</a>
</div>
</div>
<figure class="feature-image screenshot">
<a href="https://www.linkedin.com/groups/12986178/"><img src="assets/images/community.jpg" alt="The Design and Economics group on LinkedIn, with recordings of past sessions" loading="lazy"></a>
</figure>
</section>
