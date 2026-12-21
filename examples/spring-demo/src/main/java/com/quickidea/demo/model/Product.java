package com.quickidea.demo.model;

/**
 * Domain entity representing a catalog item in QuickShop.
 */
public class Product {
    private Long id;
    private String name;
    private String category;
    private double price;
    private int stock;

    public Product(Long id, String name, String category, double price, int stock) {
        this.id = id;
        this.name = name;
        this.category = category;
        this.price = price;
        this.stock = stock;
    }

    public Long getId() {
        return id;
    }

    public void setId(Long id) {
        this.id = id;
    }

    public String getName() {
        return name;
    }

    public void setName(String name) {
        this.name = name;
    }

    public String getCategory() {
        return category;
    }

    public double getPrice() {
        return price;
    }

    public int getStock() {
        return stock;
    }

    public void setStock(int stock) {
        this.stock = stock;
    }

    public String toJson() {
        return String.format(
                "{\"id\":%d,\"name\":\"%s\",\"category\":\"%s\",\"price\":%.2f,\"stock\":%d}",
                id,
                name.replace("\"", "\\\""),
                category.replace("\"", "\\\""),
                price,
                stock
        );
    }
}
