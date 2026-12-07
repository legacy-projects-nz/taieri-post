-- updated_by holds a people.id (text such as 'ST'), so a uuid column made every fuel card save fail.
alter table van_fuel_cards alter column updated_by type text using updated_by::text;
